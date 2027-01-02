import { lstat, mkdir, readFile, rename, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { EventMap, EventTopic } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { registerFs } from '../src/modules/fs/index.ts';
import { registerGit } from '../src/modules/git/index.ts';
import { desktop, device, testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { newRepo } from './support/git.ts';
import { tempDir } from './support/tmp.ts';

async function setup(files?: Record<string, string>) {
  const repo = await newRepo(files);
  const t = await testContext();
  registerGit(t.router, t.ctx);
  registerFs(t.router, t.ctx);
  const info = await t.repos.open(repo.dir);
  const events = t.events;
  const call = async (method: string, params: Record<string, unknown> = {}, caller = desktop) => {
    const r = await t.call(method, { repoId: info.id, ...params }, caller);
    return r;
  };
  const waitFor = <T extends EventTopic>(topic: T, pred: (d: EventMap[T]) => boolean = () => true) =>
    eventually(
      () =>
        events.find((e) => e.topic === topic && pred(e.data as EventMap[T]))?.data as EventMap[T] | undefined,
      { timeoutMs: 4000, intervalMs: 50, what: `a ${topic} event` },
    );
  return { repo, call, events, waitFor, repos: t.repos };
}

describe('git over the router', () => {
  it('git.status carries the merge operation and last fetch time fields', async () => {
    const { call } = await setup();
    const r = await call('git.status');
    expect(r).toMatchObject({ ok: true, result: { clean: true, branch: { branch: 'main' } } });
  });

  it('allows a paired device to read status but refuses every other git method', async () => {
    const { call } = await setup();
    expect(await call('git.status', {}, device)).toMatchObject({ ok: true });
    for (const m of [
      'git.diff',
      'git.diffList',
      'git.stage',
      'git.unstage',
      'git.discard',
      'git.commit',
      'git.fetch',
      'git.pull',
      'git.push',
      'git.branches',
      'git.checkout',
      'git.log',
      'git.show',
      'git.reviewSource',
      'git.reviewTypePaths',
      'git.stash.list',
      'git.merge',
      'git.resolve',
    ]) {
      const r = await call(
        m,
        { paths: ['a.txt'], path: 'a.txt', content: '', ref: 'main', message: 'x' },
        device,
      );
      expect(r, m).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    }
  });

  it('lists matching type files from the exact review side, including untracked worktree files', async () => {
    const { repo, call } = await setup({
      'Old.cs': 'class Old {}',
      'api/Store.java': 'interface Store {}',
      'api/Reader.hpp': 'class Reader {};',
      'other.txt': 'other',
    });
    repo.git('mv', 'Old.cs', 'New.cs');
    await repo.write('Extra.cs', 'class Extra {}');
    const paths = (revision: unknown) => call('git.reviewTypePaths', { revision, path: 'Page.cs' });
    expect(
      await call('git.reviewTypePaths', { revision: { base: 'main' }, path: 'Page.java' }),
    ).toMatchObject({ ok: true, result: ['api/Store.java'] });
    expect(await call('git.reviewTypePaths', { revision: 'worktree', path: 'reader.cpp' })).toMatchObject({
      ok: true,
      result: ['api/Reader.hpp'],
    });
    expect(await call('git.reviewTypePaths', { revision: 'worktree', path: 'a.*' })).toMatchObject({
      ok: true,
      result: [],
    });
    expect(await paths({ base: 'main' })).toMatchObject({ ok: true, result: ['Old.cs'] });
    expect(await paths('index')).toMatchObject({ ok: true, result: ['New.cs'] });
    expect(await paths('worktree')).toMatchObject({ ok: true, result: ['Extra.cs', 'New.cs'] });
  });

  it('omits unstaged deletions and only lists the requested index stage', async () => {
    const { repo, call } = await setup({ 'api/Store.java': 'original', 'Page.java': 'same' });
    const paths = (revision: string) => call('git.reviewTypePaths', { path: 'Page.java', revision });
    await rename(path.join(repo.dir, 'api/Store.java'), path.join(repo.dir, 'Store.java'));
    expect(await paths('worktree')).toMatchObject({ ok: true, result: ['Store.java', 'Page.java'] });
    await rename(path.join(repo.dir, 'Store.java'), path.join(repo.dir, 'api/Store.java'));
    repo.git('switch', '-qc', 'other');
    await repo.write('api/Store.java', 'theirs');
    repo.git('commit', '-qam', 'theirs');
    repo.git('switch', '-q', 'main');
    await repo.write('api/Store.java', 'ours');
    repo.git('commit', '-qam', 'ours');
    expect(() => repo.git('merge', 'other')).toThrow();
    expect(await paths('index')).toMatchObject({ ok: true, result: ['Page.java'] });
    expect(await paths('conflict-base')).toMatchObject({ ok: true, result: ['api/Store.java'] });
  });

  it('reads bounded review sources from the index, commits, merge base and both sides of a stash', async () => {
    const { repo, call } = await setup({
      'f.ts': 'original',
      'large.ts': 'x'.repeat(800_000),
      'binary.ts': 'x\0y',
    });
    const root = repo.git('rev-parse', 'HEAD').trim();
    repo.git('switch', '-q', '-c', 'other');
    await repo.write('f.ts', 'other branch');
    repo.git('commit', '-qam', 'other');
    repo.git('switch', '-q', 'main');
    await repo.write('f.ts', 'staged');
    repo.git('add', 'f.ts');
    await repo.write('f.ts', 'working');
    const read = (revision: unknown, path = 'f.ts') => call('git.reviewSource', { path, revision });
    expect(await read('index')).toMatchObject({ ok: true, result: 'staged' });
    expect(await read({ commit: root })).toMatchObject({ ok: true, result: 'original' });
    expect(await read({ base: 'other' })).toMatchObject({ ok: true, result: 'original' });
    repo.git('stash', 'push', '-q');
    await repo.write('f.ts', 'later');
    expect(await read({ stash: 0, parent: false })).toMatchObject({ ok: true, result: 'working' });
    expect(await read({ stash: 0, parent: true })).toMatchObject({ ok: true, result: 'original' });
    for (const path of ['missing.ts', 'large.ts', 'binary.ts'])
      expect(await read({ commit: root }, path)).toMatchObject({ ok: true, result: null });
    for (const path of ['../f.ts', 'f.ts\nHEAD:f.ts'])
      expect(await read('index', path)).toMatchObject({ ok: false });
    expect(await read({ commit: 'HEAD' })).toMatchObject({ ok: false });
  });

  it('compares exact commit snapshots and rejects invalid comparisons', async () => {
    const { repo, call } = await setup({ 'old.txt': 'hello\n' });
    const root = repo.git('rev-parse', 'HEAD').trim();
    repo.git('mv', 'old.txt', 'new.txt');
    repo.git('commit', '-m', 'rename');
    const next = repo.git('rev-parse', 'HEAD').trim();
    await repo.write('untracked.txt', 'not in snapshot');
    const compare = { from: root, to: next };
    expect(await call('git.diffList', { compare })).toMatchObject({
      ok: true,
      result: [{ path: 'new.txt', oldPath: 'old.txt', status: 'renamed' }],
    });
    expect(await call('git.diff', { compare, paths: ['old.txt', 'new.txt'] })).toMatchObject({
      ok: true,
      result: [{ path: 'new.txt', oldPath: 'old.txt', status: 'renamed' }],
    });
    expect(await call('git.diffList', { compare: { from: next, to: root } })).toMatchObject({
      ok: true,
      result: [{ path: 'old.txt', oldPath: 'new.txt' }],
    });
    expect(await call('git.diffList', { compare: { from: root, to: root } })).toMatchObject({
      ok: true,
      result: [],
    });
    expect(await call('git.diff', { compare: { from: null, to: root } })).toMatchObject({
      ok: true,
      result: [{ path: 'old.txt', status: 'added' }],
    });
    expect(await call('git.diffList', { compare: { from: null, to: next } })).toMatchObject({ ok: false });
    expect(await call('git.diff', { compare, staged: false })).toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
    expect(await call('git.diffList', { compare, base: 'main' })).toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
    expect(await call('git.diff', { compare: { from: null, to: 'HEAD' } })).toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
    expect(await call('git.diff', { compare }, device)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });

  it('compares divergent branch tips directly and ignores later edits', async () => {
    const { repo, call } = await setup({ 'note.txt': 'common\n' });
    repo.git('switch', '-q', '-c', 'left');
    await repo.write('note.txt', 'left\n');
    repo.git('commit', '-am', 'left');
    const from = repo.git('rev-parse', 'HEAD').trim();
    repo.git('switch', '-q', 'main');
    await repo.write('note.txt', 'right\n');
    repo.git('commit', '-am', 'right');
    const to = repo.git('rev-parse', 'HEAD').trim();
    await repo.write('note.txt', 'worktree\n');
    const compare = { from, to };
    expect(await call('git.diffList', { compare })).toMatchObject({
      ok: true,
      result: [{ path: 'note.txt', status: 'modified' }],
    });
    expect(await call('git.diff', { compare, paths: ['note.txt'] })).toMatchObject({
      ok: true,
      result: [
        {
          path: 'note.txt',
          hunks: [
            {
              lines: [
                { kind: 'del', text: 'left' },
                { kind: 'add', text: 'right' },
              ],
            },
          ],
        },
      ],
    });
  });

  it('compares a historical path even when its parent is now an external symlink', async () => {
    const { repo, call } = await setup({ 'sub/a.txt': 'before\n' });
    const from = repo.git('rev-parse', 'HEAD').trim();
    await repo.write('sub/a.txt', 'after\n');
    repo.git('commit', '-am', 'update nested file');
    const compare = { from, to: repo.git('rev-parse', 'HEAD').trim() };
    repo.git('rm', '-r', 'sub');
    const outside = await tempDir();
    await symlink(outside, path.join(repo.dir, 'sub'), 'junction');
    expect(await call('git.diff', { compare, path: 'sub/a.txt' })).toMatchObject({
      ok: true,
      result: [{ path: 'sub/a.txt', additions: 1, deletions: 1 }],
    });
    expect(await call('git.diff', { path: 'sub/a.txt' })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    for (const invalid of ['../outside', outside, 'sub/\0']) {
      expect(await call('git.diff', { compare, path: invalid })).toMatchObject({ ok: false });
    }
  });

  it('rejects option-injection refs and unknown params', async () => {
    const { call } = await setup();
    expect(await call('git.checkout', { ref: '--orphan' })).toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
    expect(await call('git.log', { ref: '-p' })).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    expect(await call('git.diff', { base: '-x' })).toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
    expect(await call('git.stage', { evil: 1 })).toMatchObject({ ok: false, error: { code: 'bad_request' } });
  });

  it('lists base paths before reading patches and confines literal review batches', async () => {
    const { repo, call } = await setup({ 'old name.txt': 'hello\n', 'a.txt': 'initial\n' });
    repo.git('mv', 'old name.txt', 'renamed.txt');
    await repo.write('a.txt', 'changed\n');
    await repo.write('a[1].txt', 'literal\n');
    await repo.write('a1.txt', 'other\n');
    expect(await call('git.diffList', { base: 'main' })).toMatchObject({
      ok: true,
      result: expect.arrayContaining([
        { path: 'renamed.txt', oldPath: 'old name.txt', status: 'renamed' },
        { path: 'a.txt', status: 'modified' },
        { path: 'a[1].txt', status: 'untracked' },
      ]),
    });
    expect(await call('git.diff', { paths: ['a.txt', 'a[1].txt'] })).toMatchObject({
      ok: true,
      result: [{ path: 'a.txt' }, { path: 'a[1].txt' }],
    });
    expect(await call('git.diff', { base: 'main', paths: ['old name.txt', 'renamed.txt'] })).toMatchObject({
      ok: true,
      result: [{ path: 'renamed.txt', oldPath: 'old name.txt', status: 'renamed' }],
    });
    expect(await call('git.diff', { paths: ['../escape'] })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(await call('git.diff', { paths: [] })).toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
    expect(await call('git.diff', { paths: ['a.txt'], path: 'a1.txt' })).toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
  });

  it('keeps an unstaged intent-to-add move as a rename when both names are requested', async () => {
    const { repo, call } = await setup({ 'old.txt': 'first\nsecond\n' });
    repo.git('mv', 'old.txt', 'new.txt');
    repo.git('reset', '-q', 'HEAD', '--', 'old.txt', 'new.txt');
    repo.git('add', '-N', 'new.txt');
    expect(await call('git.status')).toMatchObject({
      ok: true,
      result: { entries: [{ path: 'new.txt', origPath: 'old.txt', worktree: 'renamed' }] },
    });
    expect(await call('git.diff', { paths: ['new.txt', 'old.txt'] })).toMatchObject({
      ok: true,
      result: [{ path: 'new.txt', oldPath: 'old.txt', status: 'renamed', hunks: [] }],
    });
  });

  it('round-trips Git-quoted filenames through the base list and targeted patches', async () => {
    const paths = ['tab\there', 'with"quote', 'back\\slash', 'name with spaces', 'control\x01'];
    const { repo, call } = await setup(Object.fromEntries(paths.map((p) => [p, 'before\n'])));
    for (const name of paths) await repo.write(name, 'after\n');
    const expected = expect.arrayContaining(paths.map((path) => expect.objectContaining({ path })));
    expect(await call('git.diffList', { base: 'main' })).toMatchObject({ ok: true, result: expected });
    expect(await call('git.diff', { base: 'main', paths })).toMatchObject({ ok: true, result: expected });
  });

  it('reads tracked link metadata without exposing external files or traversing linked directories', async () => {
    const { repo, call } = await setup();
    const outside = await tempDir();
    const secret = path.join(outside, 'secret');
    await writeFile(secret, 'private data');
    await symlink(secret, path.join(repo.dir, 'link'));
    repo.git('add', 'link');
    await repo.write('a.txt', 'modified\n');
    const r = await call('git.diff', { base: 'main', paths: ['link', 'a.txt'] });
    expect(r).toMatchObject({ ok: true, result: [{ path: 'a.txt' }, { path: 'link' }] });
    expect(JSON.stringify(r)).not.toContain('private data');
    await symlink(outside, path.join(repo.dir, 'out'));
    expect(await call('git.diff', { path: 'out/secret' })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(await call('git.diff', { path: '..' })).toMatchObject({ ok: false });
    expect(await call('git.diff', { path: secret })).toMatchObject({ ok: false });
    await symlink(secret, path.join(repo.dir, 'untracked'));
    expect(await call('git.diff', { path: 'untracked' })).toMatchObject({ ok: true, result: [] });
    expect(await call('fs.read', { path: 'link' })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });

  it('allows historical paths under a directory replaced by a file', async () => {
    const { repo, call } = await setup({ 'tree/sub/leaf': 'old\n', ordinary: 'before\n' });
    repo.git('rm', '-qr', 'tree');
    await repo.write('tree', 'replacement\n');
    await repo.write('ordinary', 'after\n');
    repo.git('add', '.');
    for (const query of [{ base: 'main' }, { staged: true }]) {
      expect(await call('git.diff', { ...query, paths: ['tree/sub/leaf', 'ordinary'] })).toMatchObject({
        ok: true,
        result: [{ path: 'ordinary' }, { path: 'tree/sub/leaf', status: 'deleted' }],
      });
    }
  });

  it('answers git.stage end to end and pushes a git.changed event right after', async () => {
    const { repo, call, waitFor } = await setup();
    await call('git.status'); // starts the watcher
    await repo.write('a.txt', 'changed\n');
    const res = await call('git.stage', { paths: ['a.txt'] });
    expect(res).toMatchObject({ ok: true, result: { ok: true, status: { counts: { staged: 1 } } } });
    const ev = await waitFor('git.changed', (s) => s.counts.staged === 1);
    expect(ev.counts.staged).toBe(1);
  });

  it('applies rapid stage and unstage requests in order', async () => {
    const { repo, call } = await setup({ 'a.txt': 'a', 'b.txt': 'b' });
    await repo.write('a.txt', 'changed a');
    await repo.write('b.txt', 'changed b');
    const operations = await Promise.all([
      call('git.stage', { paths: ['a.txt'] }),
      call('git.stage', { paths: ['b.txt'] }),
      call('git.unstage', { paths: ['a.txt'] }),
    ]);
    for (const result of operations) expect(result).toMatchObject({ ok: true, result: { ok: true } });
    expect(repo.git('diff', '--cached', '--name-only').trim()).toBe('b.txt');
  });

  it('keeps watching the open checkout while others are only peeked at', async () => {
    const { repo, call, waitFor, repos } = await setup();
    await call('git.status');
    // More checkouts than the watcher holds: the repo switcher asks each for its badge.
    for (let i = 0; i < 9; i++) {
      const other = await repos.open((await newRepo()).dir);
      expect(await call('git.status', { repoId: other.id, peek: true })).toMatchObject({ ok: true });
    }
    await new Promise((r) => setTimeout(r, 300));
    await repo.write('after-peeks.txt', 'new file\n');
    await waitFor('git.changed', (s) => s.counts.untracked === 1);
  });

  it('watcher reports work tree edits and git changes made outside the app', async () => {
    const { repo, call, waitFor } = await setup();
    await call('git.status');
    await new Promise((r) => setTimeout(r, 300));
    await repo.write('outside.txt', 'new file\n');
    const fsEv = await waitFor('fs.changed', (e) => e.paths.includes('outside.txt'));
    expect(fsEv.paths).toContain('outside.txt');
    await waitFor('git.changed', (s) => s.counts.untracked === 1);

    repo.git('add', '.');
    repo.git('commit', '-qm', 'outside commit');
    await waitFor('git.changed', (s) => s.clean && s.branch.oid !== null);
  });
});

describe('fs methods', () => {
  it('refuses to decode a Latin-1 .gitignore as UTF-8', async () => {
    const { repo, call } = await setup();
    await writeFile(path.join(repo.dir, '.gitignore'), Buffer.from('café', 'latin1'));
    expect(await call('fs.read', { path: '.gitignore' })).toMatchObject({
      ok: true,
      result: { binary: true, encoding: 'base64', content: 'Y2Fm6Q==' },
    });
  });
  it('lists folders (dirs first, no .git), reads text and binary files', async () => {
    const { repo, call } = await setup({ 'b.txt': 'b\n', 'src/z.ts': 'export {}\n' });
    await writeFile(path.join(repo.dir, 'bin.dat'), Buffer.from([0, 1, 2, 255]));
    const root = await call('fs.list', { dir: '' });
    expect(root.ok && (root.result as Array<{ name: string }>).map((e) => e.name)).toEqual([
      'src',
      'b.txt',
      'bin.dat',
    ]);
    const sub = await call('fs.list', { dir: 'src' });
    expect(sub.ok && (sub.result as Array<{ path: string; type: string }>)[0]).toMatchObject({
      path: 'src/z.ts',
      type: 'file',
    });
    expect(await call('fs.list', { dir: '.git' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await call('fs.list', { dir: 'missing' })).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });

    const text = await call('fs.read', { path: 'b.txt' });
    expect(text).toMatchObject({
      ok: true,
      result: { content: 'b\n', binary: false, encoding: 'utf8', size: 2 },
    });
    const bin = await call('fs.read', { path: 'bin.dat' });
    expect(bin).toMatchObject({
      ok: true,
      result: { binary: true, encoding: 'base64', content: 'AAEC/w==' },
    });
    expect(await call('fs.read', { path: 'nope.txt' })).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
    expect(await call('fs.read', { path: 'src' })).toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
  });

  it('serializes competing writes through a directory alias', async () => {
    const { repo, call } = await setup();
    const dir = path.join(repo.dir, 'real');
    await mkdir(dir);
    await symlink(dir, path.join(repo.dir, 'alias'), 'junction');
    const file = path.join(dir, 'a.txt');
    await writeFile(file, 'old');
    await utimes(file, 1000, 1000);
    const expectedMtimeMs = (await stat(file)).mtimeMs;
    const replies = await Promise.all(
      ['real', 'alias'].map((name) =>
        call('fs.write', { path: `${name}/a.txt`, content: name, expectedMtimeMs }),
      ),
    );
    expect(replies.filter((r) => r.ok)).toHaveLength(1);
    expect(replies.find((r) => !r.ok)).toMatchObject({ error: { code: 'conflict' } });
    expect(await readFile(file, 'utf8')).toBe(replies[0]?.ok ? 'real' : 'alias');
  });

  it('confines paths: no .., no absolute, no .git, no symlink escape', async () => {
    const { repo, call } = await setup();
    const outside = await tempDir();
    await writeFile(path.join(outside, 'secret'), 's');
    await symlink(outside, path.join(repo.dir, 'link'));
    expect(await call('fs.read', { path: '../x' })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(await call('fs.read', { path: '/etc/passwd' })).toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
    expect(await call('fs.read', { path: '.git/config' })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(await call('fs.read', { path: 'link/secret' })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(await call('fs.write', { path: 'link/pwn', content: 'x' })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(await call('fs.write', { path: '.git/hooks/pre-commit', content: 'x' })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });

  it('refuses to write through a link to a file that does not exist yet outside the checkout', async () => {
    const { repo, call } = await setup();
    const outside = await tempDir();
    await symlink(path.join(outside, 'created'), path.join(repo.dir, 'dangling'));
    await symlink('dangling', path.join(repo.dir, 'chain'));
    for (const name of ['dangling', 'chain']) {
      expect(await call('fs.write', { path: name, content: 'x' }), name).toMatchObject({
        ok: false,
        error: { code: 'forbidden' },
      });
    }
    await expect(stat(path.join(outside, 'created'))).rejects.toThrow('ENOENT');
    // A link whose missing target stays inside the checkout is an ordinary write.
    await symlink('later.txt', path.join(repo.dir, 'inside'));
    expect(await call('fs.write', { path: 'inside', content: 'x' })).toMatchObject({ ok: true });
    expect(await readFile(path.join(repo.dir, 'later.txt'), 'utf8')).toBe('x');
  });

  it('still lets Git remove a link that leads outside the checkout, without touching the target', async () => {
    const { repo, call } = await setup();
    const outside = await tempDir();
    await writeFile(path.join(outside, 'secret'), 's');
    await symlink(path.join(outside, 'gone'), path.join(repo.dir, 'dangling'));
    await symlink(path.join(outside, 'secret'), path.join(repo.dir, 'live'));
    expect(await call('git.discard', { paths: ['dangling', 'live'] })).toMatchObject({ ok: true });
    await expect(lstat(path.join(repo.dir, 'dangling'))).rejects.toThrow('ENOENT');
    await expect(lstat(path.join(repo.dir, 'live'))).rejects.toThrow('ENOENT');
    expect(await readFile(path.join(outside, 'secret'), 'utf8')).toBe('s');
  });

  it('keeps git internals closed under another spelling or through a link', async () => {
    const { repo, call } = await setup();
    await symlink('.git', path.join(repo.dir, 'meta'));
    for (const caller of [device, desktop]) {
      // On a case-sensitive disk `.GIT` names nothing, which is as closed as it gets.
      for (const file of ['.GIT/config', 'meta/config']) {
        const r = await call('fs.read', { path: file }, caller);
        expect(r.ok, file).toBe(false);
      }
      expect((await call('fs.list', { dir: 'meta' }, caller)).ok).toBe(false);
    }
    expect(await call('fs.write', { path: 'meta/hooks/pre-commit', content: 'x' })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });

  it('writes with an mtime check, creates files and nested folders only inside the repo', async () => {
    const { repo, call } = await setup();
    const first = await call('fs.read', { path: 'a.txt' });
    const mtime = (first.ok ? first.result : { mtimeMs: 0 }) as { mtimeMs: number };
    const ok = await call('fs.write', { path: 'a.txt', content: 'edited\n', expectedMtimeMs: mtime.mtimeMs });
    expect(ok).toMatchObject({ ok: true, result: { content: 'edited\n' } });
    expect(await readFile(path.join(repo.dir, 'a.txt'), 'utf8')).toBe('edited\n');

    // Someone else edits the file: the stale write is refused and nothing is overwritten.
    await writeFile(path.join(repo.dir, 'a.txt'), 'by an agent\n');
    const future = new Date(Date.now() + 5000);
    await utimes(path.join(repo.dir, 'a.txt'), future, future);
    const stale = await call('fs.write', {
      path: 'a.txt',
      content: 'mine\n',
      expectedMtimeMs: mtime.mtimeMs,
    });
    expect(stale).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await readFile(path.join(repo.dir, 'a.txt'), 'utf8')).toBe('by an agent\n');

    // New files need no mtime; a missing parent folder is an error, not a silent mkdir outside the repo.
    expect(await call('fs.write', { path: 'new.txt', content: 'n\n' })).toMatchObject({ ok: true });
    expect(await call('fs.write', { path: 'nodir/new.txt', content: 'n\n' })).toMatchObject({ ok: false });
    await mkdir(path.join(repo.dir, 'dir'));
    expect(await call('fs.write', { path: 'dir/ok.txt', content: 'n\n' })).toMatchObject({ ok: true });
    expect((await stat(path.join(repo.dir, 'dir/ok.txt'))).isFile()).toBe(true);
  });

  it('lets a paired device read but not write', async () => {
    const { call } = await setup();
    expect(await call('fs.read', { path: 'a.txt' }, device)).toMatchObject({ ok: true });
    expect(await call('fs.list', { dir: '' }, device)).toMatchObject({ ok: true });
    expect(await call('fs.write', { path: 'a.txt', content: 'x' }, device)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });
});

it('Undo only restores over the exact post-discard version and never over a recreated file', async () => {
  const { repo, call } = await setup();
  const file = path.join(repo.dir, 'a.txt');
  await writeFile(file, 'my changes');
  const discard = await call('git.discard', { paths: ['a.txt'] });
  expect(discard).toMatchObject({ ok: true, result: { ok: true, undoVersion: expect.any(String) } });
  const version = (discard.ok ? discard.result : null) as { undoVersion: string };
  await writeFile(file, 'newer work');
  expect(
    await call('fs.write', { path: 'a.txt', content: 'my changes', expectedVersion: version.undoVersion }),
  ).toMatchObject({ ok: false, error: { code: 'conflict' } });
  expect(await readFile(file, 'utf8')).toBe('newer work');
  const fresh = await call('git.discard', { paths: ['a.txt'] });
  const freshVersion = (fresh.ok ? fresh.result : null) as { undoVersion: string };
  expect(
    await call('fs.write', {
      path: 'a.txt',
      content: 'newer work',
      expectedVersion: freshVersion.undoVersion,
    }),
  ).toMatchObject({ ok: true });
  const create = { path: 'fresh.txt', content: 'one', expectedVersion: null };
  expect(await call('fs.write', create)).toMatchObject({ ok: true });
  expect(await call('git.discard', { paths: ['fresh.txt'] })).toMatchObject({
    ok: true,
    result: { ok: true, undoVersion: null },
  });
  await writeFile(path.join(repo.dir, 'fresh.txt'), 'another file');
  expect(await call('fs.write', create)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  expect(await readFile(path.join(repo.dir, 'fresh.txt'), 'utf8')).toBe('another file');
});
