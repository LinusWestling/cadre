import { mkdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RepoChild, RepoInfo, SessionSummary } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { registerFs } from '../src/modules/fs/index.ts';
import { registerGit } from '../src/modules/git/index.ts';
import { registerHub } from '../src/modules/hub/index.ts';
import { registerPreview } from '../src/modules/preview/index.ts';
import { findRepoDirs } from '../src/modules/repos/children.ts';
import { registerRepos } from '../src/modules/repos/index.ts';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { createWorktreeService } from '../src/modules/worktrees/index.ts';
import { testContext } from './support/context.ts';
import { newRepo } from './support/git.ts';
import { tempDir } from './support/tmp.ts';

/** A parent folder (not a repo) holding two repositories (one changed), a deep one, and noise. */
async function setup() {
  const a = await newRepo({ 'a.txt': 'a\n' });
  const b = await newRepo({ 'b.txt': 'b\n' });
  const folder = await tempDir();
  const root = await realpath(folder);
  const { rename } = await import('node:fs/promises');
  await rename(a.dir, path.join(root, 'alpha'));
  await mkdir(path.join(root, 'group'), { recursive: true });
  await rename(b.dir, path.join(root, 'group', 'beta'));
  await writeFile(path.join(root, 'group', 'beta', 'dirty.txt'), 'x\n');
  await mkdir(path.join(root, 'node_modules', 'pkg', '.git'), { recursive: true });
  await mkdir(path.join(root, '.hidden', 'repo', '.git'), { recursive: true });
  await mkdir(path.join(root, 'l1', 'l2', 'l3', 'l4', '.git'), { recursive: true });
  await writeFile(path.join(root, 'notes.md'), '# hi\n');
  await writeFile(path.join(root, 'group', 'readme.md'), '# hi\n');
  await mkdir(path.join(root, 'node_modules', 'x'), { recursive: true });
  await writeFile(path.join(root, 'node_modules', 'x', 'skip.md'), 'no\n');

  const { ctx, router, repos, sessions, call } = await testContext();
  registerRepos(router, ctx);
  registerGit(router, ctx);
  registerFs(router, ctx);
  registerPreview(router, ctx);
  registerSessions(router, ctx, {
    newWorktree: () => Promise.reject(new Error('no worktrees here')),
  });
  return { root, call, repos, sessions, ctx, router };
}

describe('folder workspaces', () => {
  it('opens a plain folder only when asked, keeps its id stable and lists it as recent', async () => {
    const { root, call } = await setup();
    expect(await call('repo.open', { path: root })).toMatchObject({
      ok: false,
      error: { code: 'not_found', message: 'not a git repository' },
    });
    const r = await call('repo.open', { path: root, folder: true });
    expect(r.ok).toBe(true);
    const info = (r as { result: RepoInfo }).result;
    expect(info).toMatchObject({ kind: 'folder', path: root, isWorktree: false, head: { branch: null } });
    const again = await call('repo.open', { path: root, folder: true });
    expect((again as { result: RepoInfo }).result.id).toBe(info.id);
    const recent = await call('repo.recent');
    expect(recent).toMatchObject({ ok: true, result: [{ id: info.id, kind: 'folder' }] });
    expect(await call('repo.get', { repoId: info.id })).toMatchObject({
      ok: true,
      result: { kind: 'folder' },
    });
  });

  it('takes a project off the list but keeps it known for its chats, until it is opened again', async () => {
    const { root, call, ctx } = await setup();
    const { id } = ((await call('repo.open', { path: root, folder: true })) as { result: RepoInfo }).result;
    const told: string[] = [];
    ctx.bus.onAny((topic, data) => {
      if (topic === 'repo.forgotten') told.push((data as { repoId: string }).repoId);
    });
    expect(await call('repo.forget', { repoId: id })).toMatchObject({ ok: true });
    expect(told).toEqual([id]);
    expect(await call('repo.recent')).toMatchObject({ result: [{ id, hidden: true }] });
    expect(await call('repo.get', { repoId: id })).toMatchObject({ ok: true, result: { path: root } });
    await call('repo.open', { path: root, folder: true });
    const again = (await call('repo.recent')) as { result: Array<{ hidden?: boolean }> };
    expect(again.result.map((x) => x.hidden)).toEqual([undefined]);
  });

  it('answers not_a_repo from git methods on a folder, while fs works', async () => {
    const { root, call } = await setup();
    const { id } = ((await call('repo.open', { path: root, folder: true })) as { result: RepoInfo }).result;
    for (const m of ['git.status', 'git.branches', 'git.log', 'git.diff']) {
      expect(await call(m, { repoId: id })).toMatchObject({ ok: false, error: { code: 'not_a_repo' } });
    }
    expect(await call('git.commit', { repoId: id, message: 'x' })).toMatchObject({
      ok: false,
      error: { code: 'not_a_repo' },
    });
    expect(await call('worktree.list', { repoId: id })).toMatchObject({ ok: false });
    const files = await call('fs.list', { repoId: id, dir: '' });
    expect(files.ok && (files.result as Array<{ name: string }>).map((e) => e.name)).toContain('alpha');
  });

  it('discovers repositories (depth <= 3, no node_modules or hidden), changed first, with counts', async () => {
    const { root, call } = await setup();
    expect(await findRepoDirs(root)).toEqual(['alpha', path.join('group', 'beta')]);
    const { id } = ((await call('repo.open', { path: root, folder: true })) as { result: RepoInfo }).result;
    const r = await call('repo.children', { repoId: id });
    const kids = (r as { result: RepoChild[] }).result;
    expect(kids.map((k) => [k.rel, k.changed, k.branch])).toEqual([
      [path.join('group', 'beta'), 1, 'main'],
      ['alpha', 0, 'main'],
    ]);
    // Each child answers the git methods under its own id, without being a recent workspace.
    const first = kids[0] as RepoChild;
    expect(await call('git.status', { repoId: first.id })).toMatchObject({
      ok: true,
      result: { entries: [{ path: 'dirty.txt' }] },
    });
    const recent = (await call('repo.recent')) as { result: Array<{ id: string }> };
    expect(recent.result.map((x) => x.id)).toEqual([id]);
    // A cached scan still reports fresh counts.
    await writeFile(path.join(root, 'alpha', 'new.txt'), 'n\n');
    const again = (await call('repo.children', { repoId: id })) as { result: RepoChild[] };
    expect(again.result.find((k) => k.rel === 'alpha')?.changed).toBe(1);
  });

  it('has no children for a repository', async () => {
    const { call } = await setup();
    const repo = await newRepo({ 'x.txt': 'x\n' });
    const info = ((await call('repo.open', { path: repo.dir })) as { result: RepoInfo }).result;
    expect(info.kind).toBe('repo');
    expect(await call('repo.children', { repoId: info.id })).toMatchObject({ ok: true, result: [] });
  });

  it('previews files from the whole folder, minus node_modules and hidden folders', async () => {
    const { root, call } = await setup();
    const { id } = ((await call('repo.open', { path: root, folder: true })) as { result: RepoInfo }).result;
    const r = await call('preview.list', { repoId: id });
    const paths = (r as { result: Array<{ path: string }> }).result.map((p) => p.path);
    expect(paths).toContain('notes.md');
    expect(paths).toContain('group/readme.md');
    expect(paths.some((p) => p.includes('node_modules'))).toBe(false);
  });

  it('starts sessions in the folder itself, never in a worktree', async () => {
    const { root, call, sessions } = await setup();
    const { id } = ((await call('repo.open', { path: root, folder: true })) as { result: RepoInfo }).result;
    const s = await call('session.create', { repoId: id, provider: 'claude', worktree: 'main' });
    expect(s).toMatchObject({ ok: true, result: { repoId: id, worktreePath: root } });
    // Asking for a worktree is no reason to refuse: there are none, so it works in the folder.
    expect(await call('session.create', { repoId: id, provider: 'claude', worktree: 'new' })).toMatchObject({
      ok: true,
      result: { worktreePath: root },
    });
    expect(sessions.list({ repoId: id })).toHaveLength(2);
  });

  it('lets an agent in the folder start child sessions there, and hand its work off', async () => {
    const { root, call, ctx, router, sessions } = await setup();
    const { service } = registerHub(router, ctx, { worktrees: createWorktreeService(ctx) });
    const { id } = ((await call('repo.open', { path: root, folder: true })) as { result: RepoInfo }).result;
    const parent = await sessions.create({ repoId: id, cwd: root, provider: 'codex', autoDelegate: true });
    // No `worktree`, and the default is a new one; asked for explicitly it is the same.
    for (const worktree of [undefined, 'new'])
      await service.callTool(parent.id, 'spawn_session', {
        provider: 'codex',
        title: 'Alpha',
        task: 'Look at alpha/a.txt',
        ...(worktree ? { worktree } : {}),
      });
    const children = sessions.list({ parentId: parent.id });
    expect(children.map((s) => s.worktreePath)).toEqual([root, root]);
    const next = await call('hub.handoff', { sessionId: parent.id, provider: 'claude', worktree: 'new' });
    expect(next).toMatchObject({ ok: true, result: { worktreePath: root } });
    await service.dispose();
  });
});

describe('session.list across repositories', () => {
  it('lists every repo without a filter and one repo with it', async () => {
    const { root, call } = await setup();
    const repo = await newRepo({ 'x.txt': 'x\n' });
    const folder = ((await call('repo.open', { path: root, folder: true })) as { result: RepoInfo }).result;
    const r = ((await call('repo.open', { path: repo.dir })) as { result: RepoInfo }).result;
    await call('session.create', {
      repoId: folder.id,
      provider: 'claude',
      worktree: 'main',
      title: 'in folder',
    });
    await call('session.create', { repoId: r.id, provider: 'codex', worktree: 'main', title: 'in repo' });
    const all = ((await call('session.list', {})) as { result: SessionSummary[] }).result;
    expect(all.map((s) => s.title).sort()).toEqual(['in folder', 'in repo']);
    const one = ((await call('session.list', { repoId: r.id })) as { result: SessionSummary[] }).result;
    expect(one.map((s) => s.title)).toEqual(['in repo']);
  });

  it('a repository git cannot read is an error, not a plain folder', async () => {
    const { ctx } = await testContext();
    const worktrees = createWorktreeService(ctx);
    const repo = await newRepo({ 'a.txt': 'a\n' });
    expect(await worktrees.hasRepository(repo.dir)).toBe(true);
    expect(await worktrees.hasRepository(await tempDir())).toBe(false);
    await writeFile(path.join(repo.dir, '.git', 'config'), '[');
    await expect(worktrees.hasRepository(repo.dir)).rejects.toThrow('bad config');
  });
});
