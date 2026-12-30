import { describe, expect, it, vi } from 'vitest';
import { registerGit } from '../src/modules/git/index.ts';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { device, testContext } from './support/context.ts';
import { newRepo } from './support/git.ts';

const phone = { ...device, connect: new AbortController().signal };

describe('Connect desktop authority', () => {
  it('refuses even a valid device method unless allowed, including forged confirmation', async () => {
    const { call, router } = await testContext();
    const handler = vi.fn(() => null);
    router.register('session.close', handler);
    expect(await call('session.close', { sessionId: 's' }, phone)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(await call('session.close', { sessionId: 's' }, device)).toMatchObject({ ok: true });
    for (const method of [
      'session.setMode',
      'session.create',
      'permission.answer',
      'permission.respond',
      'terminal.write',
      'pairing.start',
      'pairing.confirm',
      'devices.revoke',
      'settings.update',
      'session.retry',
      'session.unsent',
      'git.stage',
      'git.diff',
      'native.input',
      'push.subscribe',
    ]) {
      const out = await router.dispatch(method, { confirmYolo: true, role: 'desktop', accept: true }, phone);
      expect(out.ok).toBe(false);
      if (!out.ok) expect(['forbidden', 'not_found']).toContain(out.error.code);
    }
  });

  it('sends ordinary prompts to a mock session and stops, rejecting control input and elevated sessions', async () => {
    const { sessions, ctx, router, call } = await testContext();
    registerSessions(router, ctx, { newWorktree: async () => '' });
    const s = await sessions.create({
      repoId: 'r',
      cwd: ctx.config.dataDir,
      provider: 'codex',
      backend: 'codex-acp',
    });
    const prompt = vi.spyOn(sessions, 'prompt');
    const send = (text: string) => call('session.prompt', { sessionId: s.id, text }, phone);
    for (const text of ['/task delete', '  /yolo', '\x1b[A', 'hello\r/clear'])
      expect(await send(text)).toMatchObject({ ok: false });
    expect(prompt).not.toHaveBeenCalled();
    expect(await send('Explain the changes')).toMatchObject({ ok: true });
    expect(await call('session.cancel', { sessionId: s.id }, phone)).toMatchObject({ ok: true });
    expect(prompt).toHaveBeenCalledOnce();
    await sessions.setMode(s.id, 'yolo', { confirmYolo: true });
    expect(await send('hello')).toMatchObject({ ok: false });
    expect(prompt).toHaveBeenCalledOnce();
    for (const stop of ctx.onStop) await stop();
  });
});

it('exposes tracked changes only, with no arbitrary revision or ignored file access', async () => {
  const { router, ctx, call, repos } = await testContext();
  registerGit(router, ctx);
  const repo = await newRepo();
  try {
    const { id: repoId } = await repos.open(repo.dir);
    await repo.write('a.txt', 'changed\n');
    await repo.write('private', 'private');
    const q = { repoId, path: 'a.txt', staged: false };
    expect(await call('git.trackedDiff', q, phone)).toMatchObject({ ok: true, result: [{ path: 'a.txt' }] });
    expect(await call('git.trackedDiff', { ...q, path: 'private' }, phone)).toMatchObject({
      ok: true,
      result: [],
    });
    expect(await call('git.trackedDiff', { ...q, path: '../private' }, phone)).toMatchObject({ ok: false });
    expect(await call('git.trackedDiff', { ...q, base: 'main' }, phone)).toMatchObject({ ok: false });
    expect(await call('git.trackedDiff', q, device)).toMatchObject({ ok: false });
  } finally {
    for (const stop of ctx.onStop) await stop();
  }
});

it('bounds Connect snapshots without replacing desktop history or silently dropping a delta', async () => {
  const { sessions, ctx, router, call } = await testContext();
  registerSessions(router, ctx, { newWorktree: async () => '' });
  try {
    const s = await sessions.create({
      repoId: 'r',
      cwd: ctx.config.dataDir,
      provider: 'codex',
      backend: 'codex-acp',
    });
    const items = Array.from({ length: 10 }, (_, i) => ({
      kind: 'agent' as const,
      id: String(i),
      text: 'x'.repeat(100_000),
      at: 'now',
    }));
    vi.spyOn(sessions, 'transcript').mockImplementation((_id: string, since?: string) => ({
      items,
      cursor: 'new',
      partial: !!since,
    }));
    const output = await call('session.get', { sessionId: s.id, since: 'old' }, phone);
    expect(output).toMatchObject({ ok: true, result: { partial: false, cursor: 'new' } });
    expect(JSON.stringify(output).length).toBeLessThan(600_000);
    expect(JSON.stringify(output)).toContain('Earlier messages');
    expect(JSON.stringify(output)).toContain('"id":"9"');
    expect(await call('session.get', { sessionId: s.id }, device)).toMatchObject({
      ok: true,
      result: { items },
    });
    expect(items).toHaveLength(10);
  } finally {
    for (const stop of ctx.onStop) await stop();
  }
});
