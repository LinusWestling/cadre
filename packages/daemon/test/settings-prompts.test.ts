import { DEFAULT_PROMPTS, DESKTOP_ONLY_TOPICS, PROMPT_TEXT_MAX } from '@aieditor/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { registerHub } from '../src/modules/hub/index.ts';
import { registerSettings, SettingsStore } from '../src/modules/settings/index.ts';
import { createWorktreeService } from '../src/modules/worktrees/index.ts';
import { device, testContext } from './support/context.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const revision = { key: 'modelFit', text: 'Prefer a local model.', reason: 'Reduce usage.' };

async function setup() {
  const t = await testContext();
  const { ctx, router, sessions, dataDir, call } = t;
  registerSettings(router, ctx);
  const { service } = registerHub(router, ctx, { worktrees: createWorktreeService(ctx) });
  cleanups.push(() => service.dispose());
  const parent = await sessions.create({
    repoId: 'repo',
    cwd: dataDir,
    provider: 'codex',
    mode: 'yolo',
    autoDelegate: true,
  });
  const child = await sessions.create({
    repoId: 'repo',
    cwd: dataDir,
    provider: 'claude',
    mode: 'yolo',
    parentId: parent.id,
    origin: 'hub',
    title: 'Review defaults',
  });
  const propose = (text = revision.text, sessionId = child.id) =>
    service.callTool(sessionId, 'propose_prompt', { ...revision, text });
  const respond = (requestId: string, decision: 'apply' | 'reject') =>
    call('settings.prompt.respond', { requestId, decision });
  return { ...t, service, parent, child, propose, respond };
}

describe('Cadre prompt consent', () => {
  it('requires an explicit desktop decision for the exact revision, even with Yolo and delegation', async () => {
    const { call, propose, respond, settings, service, parent, child, events, dataDir } = await setup();
    const { status, request_id } = await propose();
    expect(status).toBe('pending');
    const proposal = {
      ...revision,
      requestId: request_id,
      sessionId: child.id,
      title: child.title,
      provider: child.provider,
      current: DEFAULT_PROMPTS.modelFit,
    };
    expect(await call('settings.prompt.list')).toEqual({ ok: true, result: [proposal] });
    expect(events.at(-1)).toEqual({ topic: 'settings.prompt.changed', data: [proposal] });
    expect(DESKTOP_ONLY_TOPICS.has('settings.prompt.changed')).toBe(true);
    expect(await call('settings.prompt.list', {}, device)).toMatchObject({ error: { code: 'forbidden' } });
    const answer = { requestId: request_id, decision: 'apply' };
    expect(await call('settings.prompt.respond', answer, device)).toMatchObject({
      error: { code: 'forbidden' },
    });
    expect(await call('settings.prompt.respond', { ...answer, text: 'Substitute' })).toMatchObject({
      error: { code: 'bad_request' },
    });
    expect(await call('settings.prompt.respond', { requestId: request_id })).toMatchObject({
      error: { code: 'bad_request' },
    });
    expect(await service.callTool(parent.id, 'list_permissions', {})).toEqual({ permissions: [] });
    await expect(
      service.callTool(parent.id, 'answer_permission', { request_id, option_id: 'apply' }),
    ).rejects.toThrow(/no such permission/);
    expect(settings.get().prompts).toEqual(DEFAULT_PROMPTS);
    const { guide } = await service.callTool(parent.id, 'app_guide', {});
    expect(guide).toContain('Settings → Skills & guidance');
    expect(guide).toContain('Settings → Help');
    expect(guide).not.toContain(revision.text);
    expect(events.some((e) => e.topic === 'settings.changed')).toBe(false);
    expect(await respond(request_id, 'apply')).toEqual({ ok: true, result: null });
    expect((await service.callTool(parent.id, 'app_guide', {})).guide).toContain(revision.text);
    expect(events.slice(-2)).toEqual([
      { topic: 'settings.prompt.changed', data: [] },
      { topic: 'settings.changed', data: settings.get() },
    ]);
    expect((await new SettingsStore(dataDir).load()).prompts).toEqual({
      ...DEFAULT_PROMPTS,
      modelFit: { enabled: true, text: revision.text },
    });
    expect(await respond(request_id, 'apply')).toMatchObject({ error: { code: 'conflict' } });
  });

  it('binds revisions to fresh IDs and never writes a rejected or superseded proposal', async () => {
    const { propose, respond, settings, dataDir } = await setup();
    const first = await propose();
    await expect(propose()).rejects.toThrow(/already pending/i);
    const second = await propose('New text');
    expect(second.request_id).not.toBe(first.request_id);
    expect(await respond(first.request_id, 'apply')).toMatchObject({ error: { code: 'conflict' } });
    expect(await respond(second.request_id, 'reject')).toMatchObject({ ok: true });
    expect(await respond(second.request_id, 'apply')).toMatchObject({ error: { code: 'conflict' } });
    expect(settings.get().prompts).toEqual(DEFAULT_PROMPTS);
    expect((await new SettingsStore(dataDir).load()).prompts).toEqual(DEFAULT_PROMPTS);
  });

  it('invalidates concurrent approvals after an edit or toggle, including change then restore', async () => {
    const { propose, respond, settings } = await setup();
    const original = DEFAULT_PROMPTS.modelFit;
    const first = await propose();
    const disabled = { ...original, enabled: false };
    const [, stale] = await Promise.all([
      settings.patch({ prompts: { modelFit: disabled } }),
      respond(first.request_id, 'apply'),
    ]);
    expect(stale).toMatchObject({ error: { code: 'conflict' } });
    const second = await propose();
    await settings.patch({ prompts: { modelFit: original } });
    await settings.patch({ prompts: { modelFit: disabled } });
    expect(await respond(second.request_id, 'apply')).toMatchObject({ error: { code: 'conflict' } });
    const third = await propose();
    await settings.patch({ theme: 'dark' });
    expect(await respond(third.request_id, 'apply')).toMatchObject({ ok: true });
    expect(settings.get().prompts.modelFit).toEqual({ enabled: false, text: revision.text });
  });

  it('allows at most one competing revision to win and rejects replay from another window', async () => {
    const { propose, parent, respond, settings } = await setup();
    const first = await propose();
    const other = await propose('Alternative', parent.id);
    const results = await Promise.all([first, other, first].map((p) => respond(p.request_id, 'apply')));
    expect(results.map((r) => r.ok)).toEqual([true, false, false]);
    expect(settings.get().prompts.modelFit.text).toBe(revision.text);
    expect(settings.proposals()).toEqual([]);
  });

  it('expires only proposals for the edited key and drops all pending revisions on restart', async () => {
    const { propose, service, child, settings, respond, dataDir } = await setup();
    const first = await propose();
    const second = await service.callTool(child.id, 'propose_prompt', { ...revision, key: 'taskOffer' });
    await settings.patch({ prompts: { modelFit: { enabled: true, text: 'My own version' } } });
    expect(await respond(first.request_id, 'apply')).toMatchObject({ error: { code: 'conflict' } });
    expect(settings.proposals().map((p) => p.requestId)).toEqual([second.request_id]);
    const restarted = new SettingsStore(dataDir);
    await restarted.load();
    expect(restarted.proposals()).toEqual([]);
    await expect(restarted.respondPrompt(second.request_id, 'apply')).rejects.toMatchObject({
      code: 'conflict',
    });
    expect(restarted.get().prompts.taskOffer).toEqual(DEFAULT_PROMPTS.taskOffer);
  });

  it('refuses invalid, unchanged and spoofed proposals', async () => {
    const { service, child, settings } = await setup();
    for (const change of [
      { text: DEFAULT_PROMPTS.modelFit.text },
      { text: ' ' },
      { text: 'a\0b' },
      { text: 'x'.repeat(PROMPT_TEXT_MAX + 1) },
      { reason: ' ' },
      { key: 'other' },
      { enabled: true },
      { sessionId: 'other' },
      { decision: 'apply' },
    ]) {
      await expect(
        service.callTool(child.id, 'propose_prompt', { ...revision, ...change }),
      ).rejects.toThrow();
    }
    expect(settings.proposals()).toEqual([]);
  });
});

it('compares the original prompt inside the same queue as concurrent saves', async () => {
  const { call, settings } = await setup();
  const expectedPrompts = { modelFit: settings.get().prompts.modelFit };
  const save = (text: string) =>
    call('settings.set', { patch: { prompts: { modelFit: { text, enabled: true } } }, expectedPrompts });
  const results = await Promise.all([save('Window A'), save('Window B')]);
  expect(results.filter((x) => x.ok)).toHaveLength(1);
  expect(results.find((x) => !x.ok)).toMatchObject({ error: { code: 'conflict' } });
  expect(settings.get().prompts.modelFit.text).toBe('Window A');
  expect(
    await call('settings.set', { patch: { prompts: { modelFit: DEFAULT_PROMPTS.modelFit } } }),
  ).toMatchObject({ ok: false });
  const expected = { text: 'Window A', enabled: false };
  expect(
    await call('settings.set', {
      expectedPrompts: { modelFit: expected },
      patch: { prompts: { modelFit: DEFAULT_PROMPTS.modelFit } },
    }),
  ).toMatchObject({ error: { code: 'conflict' } });
});
