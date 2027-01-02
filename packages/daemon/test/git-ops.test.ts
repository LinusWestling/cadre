import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildPatch, parseDiff } from '../src/modules/git/diff.ts';
import * as ops from '../src/modules/git/ops.ts';
import { prepareUndo } from '../src/modules/git/undo.ts';
import { newRepo, withRemote } from './support/git.ts';

const FIVE = `${Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n')}\n`;

/** Change line 2 and line 28 so the diff has two separate hunks. */
const twoHunks = FIVE.replace('line 2\n', 'line 2 changed\n').replace('line 28\n', 'line 28 changed\n');

describe('parseDiff', () => {
  it('parses modified, added, deleted, renamed, binary files and "no newline"', () => {
    const raw = [
      'diff --git a/a.txt b/a.txt',
      'index 111..222 100644',
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1,3 +1,3 @@ fn',
      ' one',
      '-two',
      '+TWO',
      ' three',
      '\\ No newline at end of file',
      'diff --git a/new.txt b/new.txt',
      'new file mode 100644',
      'index 000..333',
      '--- /dev/null',
      '+++ b/new.txt',
      '@@ -0,0 +1 @@',
      '+hi',
      'diff --git a/gone.txt b/gone.txt',
      'deleted file mode 100644',
      'index 444..000',
      '--- a/gone.txt',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-bye',
      'diff --git a/old.ts b/new.ts',
      'similarity index 90%',
      'rename from old.ts',
      'rename to new.ts',
      'diff --git a/img.png b/img.png',
      'index 555..666 100644',
      'Binary files a/img.png and b/img.png differ',
    ].join('\n');
    const files = parseDiff(raw);
    expect(files.map((f) => [f.path, f.status])).toEqual([
      ['a.txt', 'modified'],
      ['new.txt', 'added'],
      ['gone.txt', 'deleted'],
      ['new.ts', 'renamed'],
      ['img.png', 'modified'],
    ]);
    const a = files[0];
    expect(a).toMatchObject({ additions: 1, deletions: 1 });
    expect(a?.hunks[0]?.lines.map((l) => l.kind)).toEqual(['context', 'del', 'add', 'context', 'meta']);
    expect(a?.hunks[0]?.lines[1]).toMatchObject({ oldNo: 2, text: 'two' });
    expect(a?.hunks[0]?.lines[2]).toMatchObject({ newNo: 2, text: 'TWO' });
    expect(files[3]?.oldPath).toBe('old.ts');
    expect(files[4]?.binary).toBe(true);
  });

  it('gives identical hunks distinct ids and builds a patch from chosen hunks only', () => {
    const hunk = ['@@ -1 +1 @@', '-a', '+b'];
    const raw = ['diff --git a/x b/x', '--- a/x', '+++ b/x', ...hunk, ...hunk.map((l) => l)].join('\n');
    const [f] = parseDiff(raw);
    expect(f?.hunks).toHaveLength(2);
    const ids = f?.hunks.map((h) => h.id) ?? [];
    expect(new Set(ids).size).toBe(2);
    const patch = buildPatch(f as NonNullable<typeof f>, [ids[1] as string]);
    expect(patch.match(/^@@/gm)).toHaveLength(1);
  });
});

describe('diff modes', () => {
  it('reads unstaged, staged, untracked, vs base and commit diffs', async () => {
    const r = await newRepo({ 'a.txt': 'one\ntwo\nthree\n' });
    r.git('switch', '-q', '-c', 'feat');
    await r.write('a.txt', 'one\nTWO\nthree\n');
    await r.write('new.txt', 'hello\n');
    r.git('add', 'a.txt');
    await r.write('a.txt', 'one\nTWO\nTHREE\n');

    const unstaged = await ops.diffFiles(r.ref, {});
    expect(unstaged.map((f) => [f.path, f.status]).sort()).toEqual([
      ['a.txt', 'modified'],
      ['new.txt', 'untracked'],
    ]);
    const one = await ops.diffFiles(r.ref, { path: 'new.txt' });
    expect(one).toHaveLength(1);
    expect(one[0]?.additions).toBe(1);

    const staged = await ops.diffFiles(r.ref, { staged: true });
    expect(staged).toHaveLength(1);
    expect(staged[0]?.hunks[0]?.lines.find((l) => l.kind === 'add')?.text).toBe('TWO');

    r.git('add', '-A');
    r.git('commit', '-qm', 'second');
    const vsBase = await ops.diffFiles(r.ref, { base: 'main' });
    expect(vsBase.map((f) => f.path).sort()).toEqual(['a.txt', 'new.txt']);
    // Work not added yet (an agent's new file) is part of what the branch changed since its base.
    await r.write('fresh.txt', 'new work\n');
    const withFresh = await ops.diffFiles(r.ref, { base: 'main' });
    expect(withFresh.map((f) => [f.path, f.status]).sort()).toEqual([
      ['a.txt', 'modified'],
      ['fresh.txt', 'untracked'],
      ['new.txt', 'added'],
    ]);

    const commit = await ops.diffFiles(r.ref, { commit: 'HEAD' });
    expect(commit.map((f) => f.path).sort()).toEqual(['a.txt', 'new.txt']);
    const root = await ops.diffFiles(r.ref, { commit: 'main' });
    expect(root.map((f) => f.path)).toEqual(['a.txt']);
    expect(root[0]?.status).toBe('added');
  });

  it('refuses paths that escape the repository', async () => {
    const r = await newRepo();
    await expect(ops.diffFiles(r.ref, { path: '../etc/passwd' })).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(ops.stage(r.ref, ['../x'])).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('stage, unstage and discard', () => {
  it('stages and unstages whole files, including an untracked one and a deletion', async () => {
    const r = await newRepo({ 'a.txt': 'x\n', 'b.txt': 'y\n' });
    await r.write('a.txt', 'x2\n');
    await r.write('c.txt', 'new\n');
    r.git('rm', '-q', '--cached', 'b.txt'); // simulate a deletion staged elsewhere
    r.git('reset', '-q', 'b.txt');
    await import('node:fs/promises').then((fs) => fs.rm(path.join(r.dir, 'b.txt')));

    let res = await ops.stage(r.ref, ['a.txt', 'c.txt', 'b.txt']);
    expect(res.ok).toBe(true);
    expect(res.status?.counts).toMatchObject({ staged: 3, unstaged: 0, untracked: 0 });
    res = await ops.unstage(r.ref, ['a.txt', 'b.txt']);
    expect(res.ok).toBe(true);
    expect(res.status?.counts).toMatchObject({ staged: 1, unstaged: 2, untracked: 0 });
    res = await ops.unstage(r.ref);
    expect(res.status?.counts.staged).toBe(0);
    res = await ops.stage(r.ref);
    expect(res.status?.counts.staged).toBe(3);
  });

  it('stages one hunk, then unstages it again', async () => {
    const r = await newRepo({ 'f.txt': FIVE });
    await r.write('f.txt', twoHunks);
    const [file] = await ops.diffFiles(r.ref, { path: 'f.txt' });
    expect(file?.hunks).toHaveLength(2);
    const first = file?.hunks[0]?.id as string;

    const res = await ops.stage(r.ref, undefined, [{ path: 'f.txt', hunkIds: [first] }]);
    expect(res.ok).toBe(true);
    const staged = await ops.diffFiles(r.ref, { path: 'f.txt', staged: true });
    expect(staged[0]?.hunks).toHaveLength(1);
    expect(staged[0]?.hunks[0]?.lines.some((l) => l.text === 'line 2 changed')).toBe(true);
    const rest = await ops.diffFiles(r.ref, { path: 'f.txt' });
    expect(rest[0]?.hunks).toHaveLength(1);
    expect(rest[0]?.hunks[0]?.lines.some((l) => l.text === 'line 28 changed')).toBe(true);

    const un = await ops.unstage(r.ref, undefined, [
      { path: 'f.txt', hunkIds: [staged[0]?.hunks[0]?.id as string] },
    ]);
    expect(un.ok).toBe(true);
    expect((await ops.diffFiles(r.ref, { path: 'f.txt', staged: true }))[0]).toBeUndefined();
    expect((await ops.diffFiles(r.ref, { path: 'f.txt' }))[0]?.hunks).toHaveLength(2);
  });

  it('stages the second hunk alone and reports a stale hunk id as a conflict', async () => {
    const r = await newRepo({ 'f.txt': FIVE });
    await r.write('f.txt', twoHunks);
    const [file] = await ops.diffFiles(r.ref, { path: 'f.txt' });
    const second = file?.hunks[1]?.id as string;
    expect((await ops.stage(r.ref, undefined, [{ path: 'f.txt', hunkIds: [second] }])).ok).toBe(true);
    const staged = await ops.diffFiles(r.ref, { path: 'f.txt', staged: true });
    expect(staged[0]?.hunks[0]?.lines.some((l) => l.text === 'line 28 changed')).toBe(true);
    await expect(ops.stage(r.ref, undefined, [{ path: 'f.txt', hunkIds: ['nope'] }])).rejects.toMatchObject({
      code: 'conflict',
    });
  });

  it('omits Undo when an edit lands between Git and the post-discard check', async () => {
    const r = await newRepo({ 'f.txt': FIVE });
    await r.write('f.txt', twoHunks);
    const [file] = await ops.diffFiles(r.ref, { path: 'f.txt' });
    const whole = await prepareUndo(r.dir, 'f.txt');
    const partial = await prepareUndo(r.dir, 'f.txt', file!.hunks.slice(1));
    expect(whole).toBeDefined();
    expect(partial).toBeDefined();
    await r.write('f.txt', FIVE.replace('line 28\n', 'line 28 changed\n'));
    expect(await partial!()).toEqual(expect.any(String));
    await r.write('f.txt', FIVE.replace('line 28\n', 'line 28 changed\n').replace('line 2\n', 'line x\n'));
    expect(await partial!()).toBeUndefined();
    await r.write('f.txt', FIVE.replace('line 2\n', 'line x\n'));
    expect(await whole!()).toBeUndefined();
  });

  it('discards one hunk, a whole file, an untracked file, and everything', async () => {
    const r = await newRepo({ 'f.txt': FIVE, 'g.txt': 'g\n' });
    await r.write('f.txt', twoHunks);
    const [file] = await ops.diffFiles(r.ref, { path: 'f.txt' });
    let res = await ops.discard(r.ref, undefined, [
      { path: 'f.txt', hunkIds: [file?.hunks[0]?.id as string] },
    ]);
    expect(res.ok).toBe(true);
    expect(res.undoVersion).toEqual(expect.any(String));
    expect(await readFile(path.join(r.dir, 'f.txt'), 'utf8')).toBe(
      FIVE.replace('line 28\n', 'line 28 changed\n'),
    );

    res = await ops.discard(r.ref, ['f.txt']);
    expect(res.ok).toBe(true);
    expect(await readFile(path.join(r.dir, 'f.txt'), 'utf8')).toBe(FIVE);

    await r.write('u.txt', 'untracked\n');
    res = await ops.discard(r.ref, ['u.txt']);
    expect(res.ok).toBe(true);
    expect(res.status?.clean).toBe(true);

    await r.write('g.txt', 'changed\n');
    await r.write('u2.txt', 'x\n');
    r.git('add', 'g.txt');
    res = await ops.discard(r.ref);
    expect(res.status?.clean).toBe(true);
    expect(await readFile(path.join(r.dir, 'g.txt'), 'utf8')).toBe('g\n');
  });
});

describe('commit', () => {
  it('commits the staged set, shows the result, and supports amend', async () => {
    const r = await newRepo({ 'a.txt': '1\n', 'b.txt': '1\n' });
    await r.write('a.txt', '2\n');
    await r.write('b.txt', '2\n');
    await ops.stage(r.ref, ['a.txt']);
    let res = await ops.commit(r.ref, 'Change a\n\nwith a body', {});
    expect(res.ok).toBe(true);
    expect(res.stdout).toMatch(/\[main [0-9a-f]+\] Change a/);
    expect(res.status?.counts).toMatchObject({ staged: 0, unstaged: 1 });

    await ops.stage(r.ref);
    res = await ops.commit(r.ref, 'Everything', {});
    expect(res.ok).toBe(true);
    expect(res.status?.clean).toBe(true);

    res = await ops.commit(r.ref, 'nothing to commit', {});
    expect(res.ok).toBe(false);
    expect(res.stdout + res.stderr).toMatch(/nothing to commit|nothing added/);

    res = await ops.commit(r.ref, 'Everything (amended)', { amend: true });
    expect(res.ok).toBe(true);
    const log = await ops.log(r.ref, { limit: 10 });
    expect(log.map((c) => c.subject)).toEqual(['Everything (amended)', 'Change a', 'init']);
    expect(log[1]?.body).toBe('with a body');
  });
});

describe('remotes: fetch, push, pull', () => {
  it('fetches, pushes ok, rejects a stale push, and pulls (merge and ff-only)', async () => {
    const { a, b } = await withRemote();
    await a.write('a.txt', 'one\ntwo\nthree\nfrom a\n');
    await ops.stage(a.ref);
    expect((await ops.commit(a.ref, 'a change', {})).ok).toBe(true);
    let res = await ops.push(a.ref, {});
    expect(res.ok).toBe(true);
    expect(res.command).toBe('git push');
    expect(res.stderr).toMatch(/main -> main/);

    res = await ops.fetchRemote(b.ref);
    expect(res.ok).toBe(true);
    expect(res.status?.branch.behind).toBe(1);
    expect(res.status?.lastFetchAt).toBeTruthy();

    // b commits independently, so its push is rejected (fetch first happened, so it is non-ff).
    await b.write('b.txt', 'b\n');
    await ops.stage(b.ref);
    expect((await ops.commit(b.ref, 'b change', {})).ok).toBe(true);
    res = await ops.push(b.ref, {});
    expect(res.ok).toBe(false);
    expect(res.stderr).toMatch(/rejected/);
    expect(res.exitCode).not.toBe(0);

    res = await ops.pull(b.ref, true);
    expect(res.ok).toBe(false); // diverged: ff-only refuses
    res = await ops.pull(b.ref);
    expect(res.ok).toBe(true);
    expect(res.status?.branch).toMatchObject({ ahead: 2, behind: 0 });
    res = await ops.push(b.ref, {});
    expect(res.ok).toBe(true);
  });

  it('sets an upstream for a new branch', async () => {
    const { a } = await withRemote();
    await ops.createBranch(a.ref, 'feat/x');
    const without = await ops.push(a.ref, {});
    expect(without.ok).toBe(false);
    expect(without.stderr).toMatch(/no upstream/);
    const res = await ops.push(a.ref, { setUpstream: true });
    expect(res.ok).toBe(true);
    expect(res.status?.branch.upstream).toBe('origin/feat/x');
  });

  it('a pull that conflicts leaves a merge in progress', async () => {
    const { a, b } = await withRemote();
    await a.write('a.txt', 'one\nA\nthree\n');
    await ops.stage(a.ref);
    await ops.commit(a.ref, 'A', {});
    await ops.push(a.ref, {});
    await b.write('a.txt', 'one\nB\nthree\n');
    await ops.stage(b.ref);
    await ops.commit(b.ref, 'B', {});
    const res = await ops.pull(b.ref);
    expect(res.ok).toBe(false);
    expect(res.status?.operation?.kind).toBe('merge');
    expect(res.status?.counts.conflicted).toBe(1);
  });
});

describe('branches', () => {
  it('lists local and remote branches with ahead/behind, checks out, creates, and tracks a remote branch', async () => {
    const { a, b } = await withRemote();
    await ops.createBranch(a.ref, 'feat/remote-only');
    await a.write('r.txt', 'r\n');
    await ops.stage(a.ref);
    await ops.commit(a.ref, 'r', {});
    await ops.push(a.ref, { setUpstream: true });

    await ops.fetchRemote(b.ref);
    let list = await ops.branches(b.ref);
    expect(list[0]).toMatchObject({ name: 'main', current: true, remote: false, ahead: 0, behind: 0 });
    expect(list.some((x) => x.name === 'origin/feat/remote-only' && x.remote)).toBe(true);
    expect(list.some((x) => x.name === 'origin/HEAD')).toBe(false);

    const res = await ops.checkout(b.ref, 'origin/feat/remote-only');
    expect(res.ok).toBe(true);
    expect(res.status?.branch).toMatchObject({
      branch: 'feat/remote-only',
      upstream: 'origin/feat/remote-only',
    });

    expect((await ops.createBranch(b.ref, 'local-x', 'main', false)).ok).toBe(true);
    list = await ops.branches(b.ref);
    expect(list.find((x) => x.name === 'local-x')).toMatchObject({ current: false });
    expect((await ops.checkout(b.ref, 'local-x')).status?.branch.branch).toBe('local-x');
    const detached = await ops.checkout(b.ref, (await ops.log(b.ref, { limit: 1 }))[0]?.oid as string);
    expect(detached.status?.branch.branch).toBeNull();
  });

  it('marks a branch held by another worktree', async () => {
    const r = await newRepo();
    r.git('branch', 'held');
    r.git('worktree', 'add', '-q', `${r.dir}.wt`, 'held');
    const list = await ops.branches(r.ref);
    const held = list.find((x) => x.name === 'held');
    expect(held?.worktreePath).toMatch(/\.wt$/);
    expect(list.find((x) => x.name === 'main')?.worktreePath).toBeUndefined();
    await import('node:fs/promises').then((fs) => fs.rm(`${r.dir}.wt`, { recursive: true, force: true }));
  });

  it('reports a failing checkout instead of throwing', async () => {
    const r = await newRepo();
    const res = await ops.checkout(r.ref, 'no-such-branch');
    expect(res.ok).toBe(false);
    expect(res.stderr).toMatch(/invalid reference|fatal/);
  });
});

describe('log and show', () => {
  it('reads history with refs, per-path history, paging and all branches', async () => {
    const r = await newRepo({ 'a.txt': '1\n' });
    r.git('tag', 'v1');
    await r.write('b.txt', 'b\n');
    r.git('add', '.');
    r.git('commit', '-qm', 'add b');
    r.git('switch', '-q', '-c', 'side');
    await r.write('c.txt', 'c\n');
    r.git('add', '.');
    r.git('commit', '-qm', 'side commit');

    const here = await ops.log(r.ref, {});
    expect(here.map((c) => c.subject)).toEqual(['side commit', 'add b', 'init']);
    expect(here[0]?.refs).toContain('side');
    expect(here[2]?.refs).toContain('tag: v1');
    expect(here[0]?.parents).toHaveLength(1);
    expect(await ops.log(r.ref, { path: 'b.txt' })).toHaveLength(1);
    expect((await ops.log(r.ref, { limit: 1, skip: 1 }))[0]?.subject).toBe('add b');
    r.git('switch', '-q', 'main');
    expect((await ops.log(r.ref, {})).length).toBe(2);
    expect((await ops.log(r.ref, { all: true })).length).toBe(3);
  });

  it('returns [] before the first commit and shows a file at a ref', async () => {
    const r = await newRepo({ 'a.txt': 'v1\n' });
    await r.write('a.txt', 'v2\n');
    const show = await ops.showFile(r.ref, 'HEAD', 'a.txt');
    expect(show).toMatchObject({ content: 'v1\n', binary: false, size: 3 });
    await expect(ops.showFile(r.ref, 'HEAD', 'missing.txt')).rejects.toMatchObject({ code: 'not_found' });
    await expect(ops.showFile(r.ref, 'HEAD', '../x')).rejects.toMatchObject({ code: 'bad_request' });
    const empty = await import('node:fs/promises').then(async (fs) => {
      const os = await import('node:os');
      const d = await fs.mkdtemp(path.join(os.tmpdir(), 'aieditor-empty-'));
      const { execFileSync } = await import('node:child_process');
      execFileSync('git', ['init', '-q'], { cwd: d });
      return d;
    });
    expect(await ops.log({ id: 'e', path: empty }, {})).toEqual([]);
    await import('node:fs/promises').then((fs) => fs.rm(empty, { recursive: true, force: true }));
  });
});

describe('stash', () => {
  it('pushes (with untracked), lists, applies, pops and drops', async () => {
    const r = await newRepo({ 'a.txt': 'x\n' });
    await r.write('a.txt', 'changed\n');
    await r.write('u.txt', 'untracked\n');
    let res = await ops.stashPush(r.ref, 'WIP labels', true);
    expect(res.ok).toBe(true);
    expect(res.status?.clean).toBe(true);
    await r.write('a.txt', 'second\n');
    res = await ops.stashPush(r.ref, undefined, false);
    expect(res.ok).toBe(true);

    const list = await ops.stashList(r.ref);
    expect(list.map((s) => [s.index, s.ref])).toEqual([
      [0, 'stash@{0}'],
      [1, 'stash@{1}'],
    ]);
    expect(list[1]?.message).toBe('WIP labels');

    const peek = await ops.diffFiles(r.ref, { commit: 'stash@{1}' });
    expect(peek.map((f) => f.path)).toEqual(['a.txt']);

    res = await ops.stashApply(r.ref, 1);
    expect(res.ok).toBe(true);
    expect(res.status?.entries.some((e) => e.path === 'a.txt')).toBe(true);
    expect((await ops.stashList(r.ref)).length).toBe(2);
    // stash internals (WIP / index commits) never show up in the all-branches history
    expect((await ops.log(r.ref, { all: true })).some((c) => /^(WIP|index) on /.test(c.subject))).toBe(false);
    await ops.discard(r.ref);
    res = await ops.stashPop(r.ref, 0);
    expect(res.ok).toBe(true);
    expect((await ops.stashList(r.ref)).length).toBe(1);
    res = await ops.stashDrop(r.ref, 0);
    expect(res.ok).toBe(true);
    expect(await ops.stashList(r.ref)).toEqual([]);
  });
});

describe('merge and conflicts', () => {
  async function conflicted() {
    const r = await newRepo({ 'a.txt': 'one\ntwo\nthree\n', 'k.txt': 'keep\n' });
    r.git('switch', '-q', '-c', 'theirs');
    await r.write('a.txt', 'one\nTHEIRS\nthree\n');
    await r.write('new-theirs.txt', 'n\n');
    r.git('add', '.');
    r.git('commit', '-qm', 'theirs');
    r.git('switch', '-q', 'main');
    await r.write('a.txt', 'one\nOURS\nthree\n');
    r.git('add', '.');
    r.git('commit', '-qm', 'ours');
    return r;
  }

  it('previews, merges cleanly and fast-forwards', async () => {
    const r = await newRepo({ 'a.txt': 'x\n' });
    r.git('switch', '-q', '-c', 'feat');
    await r.write('b.txt', 'b\n');
    r.git('add', '.');
    r.git('commit', '-qm', 'feat');
    r.git('switch', '-q', 'main');
    const pre = await ops.mergePreview(r.ref, 'feat');
    expect(pre).toMatchObject({
      commits: 1,
      filesChanged: 1,
      conflicts: [],
      fastForward: true,
      upToDate: false,
    });
    const res = await ops.merge(r.ref, 'feat');
    expect(res.ok).toBe(true);
    expect((await ops.mergePreview(r.ref, 'feat')).upToDate).toBe(true);
    await expect(ops.mergePreview(r.ref, 'nope')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('predicts a conflict, stops in a merge, serves 3-way sides, resolves, completes', async () => {
    const r = await conflicted();
    const pre = await ops.mergePreview(r.ref, 'theirs');
    expect(pre).toMatchObject({ predicted: true, conflicts: ['a.txt'], fastForward: false });

    const res = await ops.merge(r.ref, 'theirs');
    expect(res.ok).toBe(false);
    expect(res.status?.operation).toMatchObject({ kind: 'merge' });
    expect(res.status?.operation?.message).toMatch(/Merge branch 'theirs'/);
    expect(res.status?.counts.conflicted).toBe(1);

    const [c] = await ops.conflicts(r.ref);
    expect(c).toMatchObject({ path: 'a.txt', kind: 'both-modified' });
    expect(c?.base).toBe('one\ntwo\nthree\n');
    expect(c?.ours).toBe('one\nOURS\nthree\n');
    expect(c?.theirs).toBe('one\nTHEIRS\nthree\n');
    expect(c?.merged).toContain('<<<<<<<');

    const solved = await ops.resolve(r.ref, 'a.txt', 'one\nOURS and THEIRS\nthree\n');
    expect(solved.ok).toBe(true);
    expect(solved.status?.counts.conflicted).toBe(0);
    expect(await ops.conflicts(r.ref)).toEqual([]);

    const done = await ops.commit(r.ref, solved.status?.operation?.message ?? 'merge', {});
    expect(done.ok).toBe(true);
    expect(done.status?.operation).toBeUndefined();
    expect((await ops.log(r.ref, { limit: 1 }))[0]?.parents).toHaveLength(2);
  });

  it('aborts a conflicted merge', async () => {
    const r = await conflicted();
    await ops.merge(r.ref, 'theirs');
    const res = await ops.mergeAbort(r.ref);
    expect(res.ok).toBe(true);
    expect(res.status?.operation).toBeUndefined();
    expect(res.status?.clean).toBe(true);
    expect(await readFile(path.join(r.dir, 'a.txt'), 'utf8')).toBe('one\nOURS\nthree\n');
  });

  it('reports modify/delete conflicts with the right kind and null sides', async () => {
    const r = await newRepo({ 'a.txt': 'x\ny\n' });
    r.git('switch', '-q', '-c', 'del');
    r.git('rm', '-q', 'a.txt');
    r.git('commit', '-qm', 'delete');
    r.git('switch', '-q', 'main');
    await r.write('a.txt', 'x\nchanged\n');
    r.git('commit', '-qam', 'modify');
    const res = await ops.merge(r.ref, 'del');
    expect(res.ok).toBe(false);
    const [c] = await ops.conflicts(r.ref);
    expect(c).toMatchObject({ kind: 'deleted-by-them', theirs: null });
    expect(c?.ours).toBe('x\nchanged\n');
    const del = await ops.resolve(r.ref, 'a.txt', '', true);
    expect(del.ok).toBe(true);
    expect(del.status?.counts.conflicted).toBe(0);
    expect(await ops.conflicts(r.ref)).toEqual([]);
  });
});

describe('file names that look like patterns', () => {
  // A Next.js route file: as a pattern, `[id].tsx` also matches `i.tsx` and `d.tsx`.
  const files = { 'pages/[id].tsx': 'route\n', 'pages/i.tsx': 'mine\n' };
  const dirty = async () => {
    const r = await newRepo(files);
    await r.write('pages/[id].tsx', 'route edited\n');
    await r.write('pages/i.tsx', 'unsaved work\n');
    return r;
  };
  const staged = (r: Awaited<ReturnType<typeof dirty>>) => r.git('diff', '--cached', '--name-only').trim();

  it('discards only the named file', async () => {
    const r = await dirty();
    await r.write('pages/d.tsx', 'not yet added\n');
    expect((await ops.discard(r.ref, ['pages/[id].tsx'])).ok).toBe(true);
    expect(await readFile(path.join(r.dir, 'pages/[id].tsx'), 'utf8')).toBe('route\n');
    expect(await readFile(path.join(r.dir, 'pages/i.tsx'), 'utf8')).toBe('unsaved work\n');
    expect(await readFile(path.join(r.dir, 'pages/d.tsx'), 'utf8')).toBe('not yet added\n');
  });

  it('deletes only the named untracked file', async () => {
    const r = await newRepo();
    await r.write('[id].tsx', 'new route\n');
    await r.write('i.tsx', 'other new file\n');
    expect((await ops.discard(r.ref, ['[id].tsx'])).ok).toBe(true);
    await expect(readFile(path.join(r.dir, '[id].tsx'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(path.join(r.dir, 'i.tsx'), 'utf8')).toBe('other new file\n');
  });

  it('stages and unstages only the named file', async () => {
    const r = await dirty();
    expect((await ops.stage(r.ref, ['pages/[id].tsx'])).ok).toBe(true);
    expect(staged(r)).toBe('pages/[id].tsx');
    r.git('add', '-A');
    expect((await ops.unstage(r.ref, ['pages/[id].tsx'])).ok).toBe(true);
    expect(staged(r)).toBe('pages/i.tsx');
  });
});
