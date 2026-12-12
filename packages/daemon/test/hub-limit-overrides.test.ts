import { randomUUID } from 'node:crypto';
import type { HubLimit, SessionSummary, Settings } from '@aieditor/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { CallerInfo } from '../src/core/router.ts';
import { registerHub } from '../src/modules/hub/index.ts';
import { handleMcpMessage } from '../src/modules/hub/mcp.ts';
import { approvalNote } from '../src/modules/remote/notify.ts';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { createWorktreeService } from '../src/modules/worktrees/index.ts';
import { device, testContext } from './support/context.ts';
import { fakeBackend } from './support/fakeBackend.ts';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type SettingsPatch = {
  hub?: Partial<Settings['hub']>;
  providerConcurrency?: Settings['providerConcurrency'];
};

async function rig(patch: SettingsPatch = {}) {
  const { ctx, dataDir, router, bus, events, call } = await testContext();
  await ctx.settings.patch({ ...patch, hub: { autoArchive: false, ...patch.hub } });
  const sessions = new LiveSessionRegistry({ dataDir, bus, log: ctx.log, settings: ctx.settings });
  ctx.sessions = sessions;
  const { backend } = fakeBackend();
  sessions.registerBackend({
    ...backend,
    start: async (opts, sink) => {
      const live = await backend.start(opts, sink);
      live.deliverHubMessage = async (text) => {
        if (!text.startsWith('Your task, from session')) return;
        sink.state('running');
        sink.item('append', {
          id: randomUUID(),
          kind: 'agent',
          at: new Date().toISOString(),
          text: 'Starting the assigned task.',
        });
      };
      return live;
    },
  });
  await sessions.load();
  const worktrees = createWorktreeService(ctx);
  registerSessions(router, ctx, { newWorktree: async () => dataDir });
  const { service } = registerHub(router, ctx, { worktrees });
  cleanups.push(
    () => service.dispose(),
    () => sessions.stopAll(),
  );
  const create = (title: string, parentId?: string) =>
    sessions.create({
      repoId: 'repo',
      cwd: dataDir,
      provider: 'codex',
      title,
      autoDelegate: true,
      ...(parentId ? { parentId, origin: 'hub' } : {}),
    });
  const ask = (session: SessionSummary, limit: HubLimit, suggested = 9) =>
    service.callTool(session.id, 'request_limit_raise', { limit, reason: 'Parallel checks', suggested });
  const wait = (session: SessionSummary, request_id: string) =>
    service.callTool(session.id, 'wait', { request_id, timeout_s: 2 });
  const spawn = (session: SessionSummary, title: string) =>
    service.callTool(session.id, 'spawn_session', {
      provider: 'codex',
      title,
      task: 'Run checks',
      worktree: 'parent',
    });
  const list = (sessionId: string) => call('hub.limitOverride.list', { sessionId });
  return { ask, wait, spawn, list, call, create, ctx, events, service, sessions };
}

describe('session limit questions', () => {
  it.each([
    { limit: 'perParent', patch: { hub: { maxRunningChildren: 1 } }, current: 1, value: 2 },
    { limit: 'tree', patch: { hub: { maxRunningTotal: 1 } }, current: 1, value: 2 },
    { limit: 'globalSubagents', patch: { hub: { maxActive: 1 } }, current: 1, value: 2 },
    { limit: 'provider:codex', patch: { providerConcurrency: { codex: 3 } }, current: 3, value: 4 },
  ] satisfies Array<{ limit: HubLimit; patch: SettingsPatch; current: number; value: number }>)(
    'applies $limit only to the requesting session and starts its queue',
    async ({ limit, patch, current, value }) => {
      const r = await rig(patch);
      const parent = await r.create('Parent');
      const other = await r.create('Other parent');
      const first = await r.spawn(parent, 'First');
      expect(first).toMatchObject({ status: 'started', started: true });
      const before = r.ctx.settings.get();
      const request = await r.ask(parent, limit);
      const id = request.request_id;
      expect(request).toEqual({ status: 'pending', request_id: id });
      expect(await r.ask(parent, limit, 12)).toEqual(request);
      expect(await r.list(parent.id)).toMatchObject({ result: [] });
      expect(r.service.limitOverrides.value(parent.id, limit)).toBe(current);
      const question = r.sessions.permissions(parent.id)[0]!;
      expect(await r.call('permission.list', { sessionId: parent.id }, device)).toMatchObject({
        result: [question],
      });
      expect(question).toMatchObject({
        id,
        sessionId: parent.id,
        kind: 'question',
        source: 'hub',
        limitRaise: { limit, current, reason: 'Parallel checks', suggested: 9, provider: 'codex' },
      });
      expect(r.events.filter((e) => e.topic === 'permission.requested')).toEqual([
        { topic: 'permission.requested', data: question },
      ]);
      expect(approvalNote(question, parent, 'Repo')).toMatchObject({
        title: 'Question · Repo',
        path: `/?session=${parent.id}&req=${id}`,
      });
      const queued = await r.spawn(parent, 'Second');
      expect(queued).toMatchObject({
        status: 'queued',
        reason: expect.stringContaining('request_limit_raise'),
      });
      await expect(
        r.service.callTool(parent.id, 'wait', { request_id: id }, AbortSignal.abort()),
      ).resolves.toEqual(request);
      const waiting = r.wait(parent, id);

      const decision = { applied: true, value };
      expect(await r.call('hub.limitRaise.respond', { requestId: id, value }, device)).toMatchObject({
        result: decision,
      });
      await expect(waiting).resolves.toEqual(decision);
      await expect(r.wait(parent, id)).resolves.toEqual(decision);
      expect(await r.wait(parent, queued.request_id)).toMatchObject({ status: 'started', started: true });
      expect(r.sessions.permissions(parent.id)).toEqual([]);
      expect(await r.list(parent.id)).toMatchObject({ result: [{ limit, value }] });
      expect(await r.list(other.id)).toMatchObject({ result: [] });
      expect(r.service.limitOverrides.value(other.id, limit)).toBe(current);
      expect(r.ctx.settings.get()).toEqual(before);
      if (limit === 'perParent' || limit === 'tree') {
        expect((await r.spawn(other, 'Other first')).status).toBe('started');
      }
      expect((await r.spawn(other, 'Other blocked')).status).toBe('queued');

      expect(await r.call('hub.limitOverride.reset', { sessionId: parent.id, limit })).toMatchObject({
        ok: true,
      });
      expect(await r.list(parent.id)).toMatchObject({ result: [] });
      expect(r.service.limitOverrides.value(parent.id, limit)).toBe(current);
    },
  );

  it('lets only a user answer, validates bounds, and returns a declined decision', async () => {
    const r = await rig({ hub: { maxRunningChildren: 3 } });
    const parent = await r.create('Parent');
    const child = await r.create('Child', parent.id);
    const { request_id: requestId } = await r.ask(child, 'perParent');
    await expect(
      r.service.callTool(child.id, 'request_limit_raise', {
        limit: 'perParent',
        reason: 'Extra',
        value: 15,
      }),
    ).rejects.toThrow(/invalid arguments/);
    await expect(r.service.callTool(parent.id, 'list_permissions', {})).resolves.toEqual({ permissions: [] });
    await expect(
      r.service.callTool(parent.id, 'answer_permission', {
        request_id: requestId,
        option_id: 'apply',
      }),
    ).rejects.toThrow(/only the user/);
    await expect(r.wait(parent, requestId)).rejects.toThrow(/no such/);
    await expect(
      handleMcpMessage(
        r.service,
        child.id,
        {
          id: 1,
          jsonrpc: '2.0',
          method: 'tools/call',
          params: { name: 'hub.limitRaise.respond', arguments: { requestId, value: 4 } },
        },
        r.ctx.log,
      ),
    ).resolves.toMatchObject({ error: { code: -32602 } });
    expect(
      await r.call('hub.limitRaise.respond', { requestId, value: 4 }, {
        role: 'agent',
        clientId: 'agent',
      } as unknown as CallerInfo),
    ).toMatchObject({ error: { code: 'forbidden' } });
    expect(await r.call('permission.respond', { requestId, optionId: 'apply' })).toMatchObject({
      error: { code: 'forbidden' },
    });
    for (const value of [2, 3.5, 21]) {
      expect(await r.call('hub.limitRaise.respond', { requestId, value })).toMatchObject({
        error: { code: 'bad_request' },
      });
    }
    await r.ctx.settings.patch({ hub: { maxRunningChildren: 5 } });
    expect(await r.call('hub.limitRaise.respond', { requestId, value: 4 })).toMatchObject({
      error: { code: 'bad_request' },
    });
    expect(await r.list(child.id)).toMatchObject({ result: [] });
    expect(await r.call('hub.limitRaise.respond', { requestId, value: null })).toMatchObject({
      result: { applied: false },
    });
    await expect(r.wait(child, requestId)).resolves.toEqual({ applied: false });
    expect(r.sessions.permissions(child.id)).toEqual([]);
  });

  it('clears approved limits and cancels open questions when a session is archived', async () => {
    const r = await rig();
    const parent = await r.create('Parent');
    const first = await r.ask(parent, 'perParent');
    expect(await r.call('hub.limitRaise.respond', { requestId: first.request_id, value: 20 })).toMatchObject({
      result: { applied: true, value: 20 },
    });
    const second = await r.ask(parent, 'tree');
    const waiting = r.wait(parent, second.request_id);
    expect(await r.call('session.archive', { sessionId: parent.id, archived: true })).toMatchObject({
      ok: true,
    });
    await expect(waiting).resolves.toEqual({ applied: false });
    expect(r.sessions.permissions(parent.id)).toEqual([]);
    expect(await r.list(parent.id)).toMatchObject({ result: [] });
    await r.call('session.archive', { sessionId: parent.id, archived: false });
    expect(await r.list(parent.id)).toMatchObject({ result: [] });
  });

  it('inherits shared caps down the requesting branch and clears them after a final report', async () => {
    const r = await rig({ hub: { maxRunningTotal: 2 } });
    const root = await r.create('Parent');
    const child = await r.create('Child', root.id);
    const sibling = await r.create('Sibling', root.id);
    const q = await r.ask(child, 'tree');
    await r.call('hub.limitRaise.respond', { requestId: q.request_id, value: 3 });
    expect(r.service.limitOverrides.value(root.id, 'tree')).toBe(2);
    expect(r.service.limitOverrides.value(sibling.id, 'tree')).toBe(2);
    const nested = await r.spawn(child, 'Nested');
    expect(nested).toMatchObject({ status: 'started', started: true });
    expect(r.service.limitOverrides.value(nested.session_id!, 'tree')).toBe(3);
    await r.service.callTool(child.id, 'report_to_parent', { text: 'Done', done: true });
    expect(await r.list(child.id)).toMatchObject({ result: [] });
    expect(r.service.limitOverrides.value(nested.session_id!, 'tree')).toBe(2);
  });
});
