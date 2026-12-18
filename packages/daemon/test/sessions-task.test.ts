import { METHODS, type SessionSummary, TASK_LIMITS } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { registerHub } from '../src/modules/hub/index.ts';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { createWorktreeService } from '../src/modules/worktrees/index.ts';
import { device, testContext } from './support/context.ts';
import { fakeBackend } from './support/fakeBackend.ts';

const criterion = { text: 'Open offline', met: true, evidence: 'Tested in airplane mode' };
const fields = { title: 'Offline trails', criteria: [criterion], completed: false };

describe('Track as task', () => {
  it('accepts bounded, explicit user input and reserves chat links for handoff', () => {
    const { params, access } = METHODS['session.setTask'];
    expect(access).toBe('device');
    const valid = { sessionId: 'p', revision: 0, ...fields };
    expect(params.parse(valid)).toEqual(valid);
    for (const patch of [
      { title: '   ' },
      { title: 't'.repeat(TASK_LIMITS.title + 1) },
      { criteria: [] },
      { criteria: Array(TASK_LIMITS.criteria + 1).fill(criterion) },
      { criteria: [{ ...criterion, text: '\n' }] },
      { criteria: [{ ...criterion, evidence: 'x'.repeat(TASK_LIMITS.evidence + 1) }] },
      { sessionIds: ['other'] },
      { revision: -1 },
      { completed: undefined },
    ])
      expect(params.safeParse({ ...valid, ...patch }).success).toBe(false);
  });

  it('keeps one user-controlled task through handoffs, restart, archive and deletion', async () => {
    const { ctx, bus, dataDir, settings, router, call, events } = await testContext();
    const deps = { dataDir, bus, settings, log: ctx.log, env: () => ({}) };
    const reg = new LiveSessionRegistry(deps);
    await reg.load();
    reg.registerBackend(fakeBackend().backend);
    ctx.sessions = reg;
    registerSessions(router, ctx, { newWorktree: async () => dataDir });
    const hub = registerHub(router, ctx, { worktrees: createWorktreeService(ctx) });
    const req = { repoId: 'r', cwd: dataDir, provider: 'codex', backend: 'codex-acp' } as const;
    const original = await reg.create({ ...req, title: 'Investigation' });
    const child = await reg.create({ ...req, origin: 'hub', parentId: original.id });
    const initial = { sessionId: original.id, revision: 0, ...fields };
    await expect(call('session.setTask', { ...initial, sessionId: child.id })).resolves.toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
    const saved = await call('session.setTask', { ...initial, title: ' Offline trails ' }, device);
    const task = { ...fields, revision: 1, sessionIds: [original.id] };
    expect(saved).toMatchObject({ ok: true, result: { title: 'Investigation', task } });
    expect(events).toContainEqual({ topic: 'session.updated', data: expect.objectContaining({ task }) });
    expect(reg.items(original.id)).toHaveLength(0);
    await expect(call('session.setTask', initial)).resolves.toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });

    // A real handoff through the router, including the privacy choice. Task text stays out of the prompt.
    const handoff = async (sessionId: string) => {
      const result = await call('hub.handoff', {
        sessionId,
        provider: req.provider,
        backend: req.backend,
        readChat: false,
      });
      if (!result.ok) throw new Error(result.error.message);
      return result.result as SessionSummary;
    };
    const next = await handoff(original.id);
    expect(next).toMatchObject({ origin: 'user', depth: 0, handoffFromId: original.id });
    expect(JSON.stringify(reg.items(next.id))).not.toContain(criterion.evidence);
    const latest = await handoff(next.id);
    expect(reg.get(original.id)?.task).toEqual({
      ...task,
      revision: 3,
      sessionIds: [original.id, next.id, latest.id],
    });
    expect(reg.list().filter((s) => s.task)).toHaveLength(1);
    expect(reg.get(child.id)?.task).toBeUndefined();
    await reg.archive(original.id, true);
    const edited = {
      title: 'Review saved trails',
      criteria: [
        { ...criterion, evidence: 'Tested after restart' },
        { text: 'Check the map', met: false, evidence: '' },
      ],
      completed: true,
    };
    await expect(
      call('session.setTask', { ...edited, sessionId: latest.id, revision: 3 }, device),
    ).resolves.toMatchObject({ ok: true });
    hub.service.dispose();
    await reg.stopAll();
    const restored = new LiveSessionRegistry(deps);
    await restored.load();
    expect(restored.get(original.id)?.task).toEqual({
      ...edited,
      revision: 4,
      sessionIds: [original.id, next.id, latest.id],
    });
    await restored.close(original.id);
    expect(restored.get(next.id)?.task).toMatchObject({
      ...edited,
      sessionIds: [next.id, latest.id],
    });
    await restored.close(latest.id);
    const reopened = restored.setTask({ ...edited, sessionId: next.id, revision: 6, completed: false });
    expect(reopened.task).toEqual({ ...edited, completed: false, sessionIds: [next.id], revision: 7 });
    await restored.stopAll();
  });
});
