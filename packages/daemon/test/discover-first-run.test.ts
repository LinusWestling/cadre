import { execFileSync } from 'node:child_process';
import { mkdir, realpath, symlink, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { envVar } from '@aieditor/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { discoverRepos, findRepos, rootsFromEnv } from '../src/modules/settings/discover.ts';
import { type Harness, makeHarness } from './skills-harness.ts';

let h: Harness;
beforeEach(async () => {
  h = await makeHarness();
});
afterEach(() => h.cleanup());

/** A minimal fake repo folder: `.git` exists, no git needed. */
async function fakeRepo(dir: string, mtimeSecondsAgo = 0): Promise<string> {
  await mkdir(path.join(dir, '.git'), { recursive: true });
  const t = new Date(Date.now() - mtimeSecondsAgo * 1000);
  await writeFile(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  await utimes(path.join(dir, '.git', 'HEAD'), t, t);
  await utimes(path.join(dir, '.git'), t, t);
  return realpath(dir);
}

describe('repo.discover', () => {
  it('finds repos in the usual code folders and at home depth 1, newest first', async () => {
    const a = await fakeRepo(path.join(h.home, 'code', 'old'), 5000);
    const b = await fakeRepo(path.join(h.home, 'Developer', 'org', 'new'), 10);
    const c = await fakeRepo(path.join(h.home, 'Documents', 'GitHub', 'doc'), 2000);
    const d = await fakeRepo(path.join(h.home, 'homerepo'), 100);
    await fakeRepo(path.join(h.home, 'code', 'a', 'b', 'too-deep'), 1);
    await fakeRepo(path.join(h.home, 'random', 'nested'), 1); // home children are not descended
    const list = await h.rpc('repo.discover');
    expect(list.map((r) => r.path)).toEqual([b, d, c, a]);
    expect(list[0]).toMatchObject({ name: 'new' });
  });

  it('skips node_modules, dot folders and symlinks, and does not loop', async () => {
    await fakeRepo(path.join(h.home, 'code', 'node_modules', 'dep'));
    await fakeRepo(path.join(h.home, 'code', '.hidden', 'repo'));
    const real = await fakeRepo(path.join(h.home, 'code', 'ok'));
    await symlink(path.join(h.home, 'code'), path.join(h.home, 'code', 'loop'), 'dir');
    await symlink(real, path.join(h.home, 'code', 'link-to-ok'), 'dir');
    await mkdir(path.join(h.home, 'Library', 'x'), { recursive: true });
    await fakeRepo(path.join(h.home, 'Library', 'repo'));
    const list = await h.rpc('repo.discover');
    expect(list.map((r) => r.path)).toEqual([real]);
  });

  it('does not descend into a repo and tolerates unreadable folders', async () => {
    const outer = await fakeRepo(path.join(h.home, 'code', 'outer'));
    await fakeRepo(path.join(h.home, 'code', 'outer', 'vendor', 'inner'));
    await mkdir(path.join(h.home, 'code', 'locked'));
    expect((await h.rpc('repo.discover')).map((r) => r.path)).toEqual([outer]);
  });

  it('excludes repos that are already in the recent list', async () => {
    const mine = await fakeRepo(path.join(h.home, 'code', 'mine'));
    // `repos.open` needs a real repository; it sits inside the one folder this test scans.
    const openedDir = path.join(h.home, 'code', 'opened');
    await mkdir(openedDir, { recursive: true });
    execFileSync('git', ['init', '-b', 'main', openedDir], { stdio: 'ignore' });
    const opened = await realpath(openedDir);
    await h.ctx.repos.open(opened);
    process.env[envVar('DISCOVER_ROOTS')] = path.join(h.home, 'code');
    const paths = (await h.rpc('repo.discover')).map((x) => x.path);
    expect(paths).toContain(mine);
    expect(paths).not.toContain(opened);
  });

  it('reports branch and dirty count from real repos', async () => {
    const env = {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'T',
      GIT_AUTHOR_EMAIL: 't@e.invalid',
      GIT_COMMITTER_NAME: 'T',
      GIT_COMMITTER_EMAIL: 't@e.invalid',
    };
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env });
    const work = path.join(h.home, 'code', 'work');
    const unborn = path.join(h.home, 'code', 'unborn');
    await mkdir(work, { recursive: true });
    await mkdir(unborn, { recursive: true });
    git(work, 'init', '-q', '-b', 'main');
    await writeFile(path.join(work, 'a.txt'), '1');
    git(work, 'add', '.');
    git(work, 'commit', '-qm', 'i');
    git(work, 'checkout', '-q', '-b', 'feature');
    await writeFile(path.join(work, 'b.txt'), '2');
    await writeFile(path.join(work, 'a.txt'), '3');
    git(unborn, 'init', '-q', '-b', 'trunk');
    // Generous budgets: under parallel test load the product's 2 s / 1 s git budget can run out.
    const list = await discoverRepos({ home: h.home, totalMs: 30_000, gitMs: 30_000 });
    expect(list.find((x) => x.name === 'work')).toMatchObject({ branch: 'feature', dirty: 2 });
    expect(list.find((x) => x.name === 'unborn')).toMatchObject({ branch: 'trunk', dirty: 0 });
  });

  it('caps the result at 30 and answers for an empty home', async () => {
    expect(await h.rpc('repo.discover')).toEqual([]);
    for (let i = 0; i < 35; i++) await fakeRepo(path.join(h.home, 'code', `r${i}`), i);
    const list = await h.rpc('repo.discover');
    expect(list).toHaveLength(30);
    expect(list[0]?.name).toBe('r0');
  });

  it('honours the roots override and is desktop-only', async () => {
    const extra = await fakeRepo(path.join(h.home, 'elsewhere', 'proj'));
    await fakeRepo(path.join(h.home, 'code', 'ignored'));
    process.env[envVar('DISCOVER_ROOTS')] = path.join(h.home, 'elsewhere');
    expect((await h.rpc('repo.discover')).map((r) => r.path)).toEqual([extra]);
    expect(rootsFromEnv({ [envVar('DISCOVER_ROOTS')]: '/a:relative:/b' })).toEqual(['/a', '/b']);
    expect(rootsFromEnv({})).toBeUndefined();
    expect(await h.call('repo.discover', {}, 'device')).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });

  it('stops scanning at the deadline', async () => {
    await fakeRepo(path.join(h.home, 'code', 'a'));
    const found = await findRepos({ home: h.home, totalMs: -1 });
    expect(found).toEqual([]);
  });
});
