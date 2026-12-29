import { realpath } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { loadImages } from '../src/modules/sessions/images.ts';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { createWorktreeService, registerWorktrees } from '../src/modules/worktrees/index.ts';
import { testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { fakeBackend } from './support/fakeBackend.ts';
import { newRepo } from './support/git.ts';

async function open(dataDir?: string) {
  const t = await testContext(dataDir ? { dataDir } : {});
  const { ctx, router, bus, settings, repos } = t;
  await settings.patch({ worktreeRoot: t.dataDir });
  const reg = new LiveSessionRegistry({
    dataDir: t.dataDir,
    bus,
    log: ctx.log,
    settings,
    repos,
    env: () => ({}),
  });
  await reg.load();
  ctx.sessions = reg;
  const fb = fakeBackend();
  const probe = fb.backend.probe.bind(fb.backend);
  fb.backend.probe = async () => {
    const info = await probe();
    info.capabilities.resume = true;
    return info;
  };
  reg.registerBackend(fb.backend);
  const wt = createWorktreeService(ctx);
  registerWorktrees(router, ctx, wt);
  registerSessions(router, ctx, {
    newWorktree: async (main, hint) => (await wt.createForSession(main, hint)).path,
  });
  return {
    ...t,
    reg,
    fb,
    wt,
    stop: async () => {
      await reg.stopAll();
      for (const stop of ctx.onStop) await stop();
    },
  };
}

it.each([false, true])('keeps the chat and its images after git cleanup, restart=%s', async (restart) => {
  const repo = await newRepo();
  const first = await open();
  const home = await first.repos.open(repo.dir);
  const { path: cwd } = await first.wt.createForSession(home.path, 'finished');
  const { id } = await first.reg.create({ repoId: home.id, cwd, provider: 'codex', backend: 'codex-acp' });
  await first.reg.waitFor(id, ['idle'], { timeoutMs: 2000 });
  first.fb.lives[0]?.sink.externalId('previous');
  const image = { mimeType: 'image/png' as const, data: 'aGVsbG8=' };
  await first.reg.prompt(id, 'old context', 'desktop', [image]);
  await eventually(() => first.reg.items(id).some((it) => it.kind === 'user' && it.delivery === 'sent'));
  if (restart) await first.reg.archive(id, true);
  repo.git('worktree', 'remove', cwd);
  if (restart) await first.stop();
  const next = restart ? await open(first.dataDir) : first;
  const old = next.reg.items(id).find((it) => it.kind === 'user' && it.text === 'old context');
  if (old?.kind !== 'user') throw new Error('missing saved message');
  expect(await loadImages(next.dataDir, id, old.images ?? [])).toMatchObject([image]);
  expect(next.reg.get(id)?.worktreePath).toBe(cwd);
  expect(await next.wt.list(home.id)).toHaveLength(1);
  if (restart) {
    await next.reg.archive(id, false);
    expect(next.fb.starts).toHaveLength(0);
  }
  await next.reg.prompt(id, 'use that context', 'device');
  const fresh = next.reg.get(id)?.worktreePath ?? '';
  expect(fresh).not.toBe(cwd);
  expect(fresh).not.toBe(home.path);
  expect(await realpath(fresh)).toBe(fresh);
  expect(next.fb.starts.at(-1)).toMatchObject({ sessionId: id, cwd: fresh, resumeExternalId: 'previous' });
  expect(next.fb.lives.at(-1)?.prompts.map((p) => p.text)).toEqual(['use that context']);
  if (!restart) expect(first.fb.lives[0]?.closes).toBe(1);
  expect(next.events.some((e) => e.topic === 'session.removed')).toBe(false);
  await next.stop();
  const saved = await open(next.dataDir);
  expect(saved.reg.get(id)?.worktreePath).toBe(fresh);
  expect(saved.reg.items(id).filter((it) => it.kind === 'user')).toHaveLength(2);
  await saved.stop();
});

it('does not reassign the path of a cleaned chat when another chat has the same title', async () => {
  const t = await open();
  const repo = await newRepo();
  const home = await t.repos.open(repo.dir);
  const { path: cwd, branch } = await t.wt.createForSession(home.path, 'finished');
  const chat = await t.reg.create({ repoId: home.id, cwd, provider: 'codex', backend: 'codex-acp' });
  await t.reg.archive(chat.id, true);
  repo.git('worktree', 'remove', cwd);
  repo.git('branch', '-d', branch);
  const other = await t.wt.createForSession(home.path, 'finished');
  expect(other.path).not.toBe(cwd);
  expect(other.branch).toBe(branch);
  await t.stop();
});

it('shares a checkout between concurrent retries and honors Archive during git add', async () => {
  const t = await open();
  const repo = await newRepo();
  const home = await t.repos.open(repo.dir);
  const { path: cwd } = await t.wt.createForSession(home.path, 'finished');
  const { id } = await t.reg.create({ repoId: home.id, cwd, provider: 'codex', backend: 'codex-acp' });
  await t.reg.waitFor(id, ['idle'], { timeoutMs: 2000 });
  repo.git('worktree', 'remove', cwd);
  const create = t.wt.createForSession.bind(t.wt);
  let release!: () => void;
  t.wt.createForSession = async (...args) => {
    const result = await create(...args);
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return result;
  };
  const retry = () => t.call('session.retry', { sessionId: id });
  const requests = Promise.all([retry(), retry()]);
  await eventually(() => !!release);
  const archived = t.reg.archive(id, true);
  release();
  await archived;
  expect(await requests).toMatchObject([{ ok: false }, { ok: false }]);
  expect(t.fb.starts).toHaveLength(1);
  expect(t.reg.get(id)?.archived).toBe(true);
  expect(t.reg.get(id)?.worktreePath).not.toBe(cwd);
  expect(await t.wt.list(home.id)).toHaveLength(2);
  expect(await retry()).toMatchObject({ ok: true });
  expect(t.fb.starts.at(-1)?.cwd).toBe(t.reg.get(id)?.worktreePath);
  await t.stop();
});
