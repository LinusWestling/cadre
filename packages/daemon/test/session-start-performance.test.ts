import { afterEach, expect, it, vi } from 'vitest';
import { registerGit } from '../src/modules/git/index.ts';
import * as runner from '../src/modules/git/runner.ts';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { WorktreeService } from '../src/modules/worktrees/service.ts';
import { testContext } from './support/context.ts';
import { newRepo } from './support/git.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

it('validates the checkout without scanning changes for session creation or duplicating status reads', async () => {
  const repo = await newRepo();
  const t = await testContext();
  const newWorktree = vi.fn(async () => repo.dir);
  registerSessions(t.router, t.ctx, { newWorktree });
  registerGit(t.router, t.ctx);
  const info = await t.repos.open(repo.dir);
  const git = vi.spyOn(runner, 'git');
  const scans = () => git.mock.calls.filter(([, args]) => args.includes('status'));
  const start = (worktree: string) =>
    t.call('session.create', { repoId: info.id, worktree, provider: 'codex', prompt: 'hello' });
  await start('main');
  await start('new');
  expect(scans()).toHaveLength(0);
  expect(newWorktree).toHaveBeenCalledWith(info.mainPath, expect.any(String));
  await t.call('git.status', { repoId: info.id, peek: true });
  expect(scans()).toHaveLength(1);
  repo.git('switch', '-q', '-c', 'fresh');
  expect((await t.repos.require(info.id)).head.branch).toBe('fresh');
  expect(scans().at(-1)?.[1]).toContain('--untracked-files=no');
});

it('records a new session worktree once and registers it without a second status per checkout', async () => {
  const repo = await newRepo();
  const t = await testContext();
  const info = await t.repos.open(repo.dir);
  const wt = new WorktreeService({ repos: t.repos, dataDir: t.dataDir, worktreeRoot: () => t.dataDir });
  const tag = vi.spyOn(wt, 'tag');
  const child = await wt.createForSession(info.path, 'check', { sessionId: 'child' });
  expect(tag).toHaveBeenCalledTimes(1);
  const git = vi.spyOn(runner, 'git');
  const list = await wt.list(info.id);
  expect(list.find((w) => w.path === child.path)).toMatchObject({ sessionId: 'child', baseBranch: 'main' });
  expect(git.mock.calls.filter(([, args]) => args.includes('--branch'))).toHaveLength(0);
});
