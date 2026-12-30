import { ChildProcess } from 'node:child_process';
import type { Socket } from 'node:net';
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

it('terminates Git as soon as a tracked diff exceeds the Connect stdout budget', async () => {
  const { router, ctx, call, repos } = await testContext();
  registerGit(router, ctx);
  const repo = await newRepo();
  const { id: repoId } = await repos.open(repo.dir);
  await repo.write('a.txt', 'x'.repeat(2 * 1024 * 1024));
  const kill = vi.spyOn(ChildProcess.prototype, 'kill');
  try {
    const q = { repoId, path: 'a.txt', staged: false };
    expect(await call('git.trackedDiff', q, phone)).toMatchObject({
      ok: false,
      error: { code: 'unsupported', message: 'Open this large change on the desktop.' },
    });
    expect(kill).toHaveBeenCalledOnce();
    const child = kill.mock.instances[0] as ChildProcess;
    expect(child.spawnargs).toContain('diff');
    expect((child.stdout as Socket).bytesRead).toBeLessThan(2 * 1024 * 1024);
  } finally {
    kill.mockRestore();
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

it('resolves both Git reads from the session, without changing direct project reads', async () => {
  const { ctx, call, router, sessions, repos } = await testContext();
  registerGit(router, ctx);
  try {
    const project = await newRepo({ 'project-file.txt': 'main' });
    const checkout = await newRepo({ 'session-file.txt': 'base' });
    const { id: repoId } = await repos.open(project.dir);
    const { path: cwd } = await repos.inspectLocation(checkout.dir);
    const s = await sessions.create({ repoId, cwd, provider: 'codex', backend: 'codex-acp' });
    await project.write('project-file.txt', 'project change');
    await checkout.write('session-file.txt', 'staged');
    checkout.git('add', '.');
    await checkout.write('session-file.txt', 'unstaged');
    const target = { repoId, sessionId: s.id };
    expect(await call('git.status', target, phone)).toMatchObject({
      ok: true,
      result: { entries: [{ path: 'session-file.txt' }] },
    });
    for (const staged of [false, true]) {
      const q = { ...target, path: 'session-file.txt', staged };
      const result = await call('git.trackedDiff', q, phone);
      expect(result).toMatchObject({ ok: true, result: [{ path: q.path }] });
      expect(JSON.stringify(result)).toContain(staged ? 'staged' : 'unstaged');
    }
    expect(await call('git.status', { ...target, sessionId: 'missing' }, phone)).toMatchObject({ ok: false });
    expect(await call('git.status', { ...target, repoId: 'wrong' }, phone)).toMatchObject({ ok: false });
    expect(await call('git.status', { ...target, cwd: project.dir }, phone)).toMatchObject({ ok: false });
    expect(await call('git.status', target, device)).toMatchObject({ ok: false });
    expect(await call('git.status', { repoId, peek: true }, device)).toMatchObject({
      ok: true,
      result: { entries: [{ path: 'project-file.txt' }] },
    });
    await checkout.cleanup();
    expect(await call('git.status', target, phone)).toMatchObject({ ok: false });
  } finally {
    for (const stop of ctx.onStop) await stop();
  }
});

it('pages Connect summaries by encoded size with a stable cursor across insertions and deletions', async () => {
  const { sessions, ctx, router, call } = await testContext();
  registerSessions(router, ctx, { newWorktree: async () => '' });
  try {
    const s = await sessions.create({ repoId: 'r', cwd: ctx.config.dataDir, provider: 'codex' });
    const list = Array.from({ length: 2100 }, (_, i) => ({
      ...s,
      id: String(i).padStart(6, '0'),
      title: '👋'.repeat(50),
    }));
    const ids = list.map((x) => x.id);
    vi.spyOn(sessions, 'list').mockReturnValue(list);
    expect(Buffer.byteLength(JSON.stringify(list))).toBeGreaterThan(768 * 1024);
    expect(await call('session.list', {}, device)).toMatchObject({ ok: true, result: list });
    expect(await call('session.listPage', {}, device)).toMatchObject({ ok: false });
    const received: string[] = [];
    let after: string | undefined;
    do {
      const out = await call('session.listPage', { after }, phone);
      expect(out).toMatchObject({ ok: true });
      if (!out.ok) throw new Error('page failed');
      expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThan(768 * 1024);
      const page = out.result as { sessions: { id: string }[]; next?: string };
      received.push(...page.sessions.map((x) => x.id));
      if (!after) {
        expect(page.next).toBe(received.at(-1));
        list.splice(received.length - 1, 1);
        list.push({ ...s, id: '000000a' });
      }
      after = page.next;
      if (after) expect(page.sessions.length).toBeGreaterThan(0);
    } while (after && received.length < 3000);
    expect(received).toEqual(ids);
    expect(after).toBeUndefined();
  } finally {
    for (const stop of ctx.onStop) await stop();
  }
});

it('keeps a bounded receipt for a large phone send and refuses oversized legacy sends before dispatch', async () => {
  const { sessions, ctx, router, call } = await testContext();
  registerSessions(router, ctx, { newWorktree: async () => '' });
  try {
    const s = await sessions.create({ repoId: 'r', cwd: ctx.config.dataDir, provider: 'codex' });
    const text = 'x'.repeat(256 * 1024);
    const clientSendId = 'c'.repeat(32);
    const send = (text: string, id?: string) =>
      call('session.prompt', { sessionId: s.id, text, clientSendId: id }, phone);
    const prompt = vi.spyOn(sessions, 'prompt');
    // The reviewed answer for the default Connect caller, whatever the route cannot carry.
    const refused = {
      ok: false,
      error: { code: 'forbidden', message: 'Send this message from the desktop.' },
    };
    expect(await send(text)).toMatchObject(refused);
    expect(await send('"'.repeat(140000))).toMatchObject(refused);
    expect(await send(`${text}x`, clientSendId)).toMatchObject(refused);
    expect(prompt).not.toHaveBeenCalled();
    expect(await send(text, clientSendId)).toMatchObject({ ok: true });
    const receipt = { kind: 'user' as const, id: 'u', at: 'now', clientSendId, source: 'device' as const };
    for (const delivery of ['queued', 'sent', 'not-sent'] as const) {
      vi.spyOn(sessions, 'transcript').mockReturnValue({
        cursor: 'new',
        partial: false,
        items: [{ ...receipt, text, delivery }],
      });
      const read = await call('session.get', { sessionId: s.id }, phone);
      expect(read).toMatchObject({ ok: true, result: { items: [{ ...receipt, delivery }] } });
      expect(JSON.stringify(read).length).toBeLessThan(2048);
    }
  } finally {
    for (const stop of ctx.onStop) await stop();
  }
});
