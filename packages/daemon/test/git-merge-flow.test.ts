import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ConflictFile, EventMap, GitOpResult, GitStatus } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { registerGit } from '../src/modules/git/index.ts';
import { testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { newRepo, type Repo } from './support/git.ts';

const BODY = `${Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n')}\n`;
/** Bytes that are not valid UTF-8, with a NUL: reading them as text and writing them back changes them. */
const png = (tail: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0xc3, 0x28, tail]);

/** The RPCs the conflict resolver's buttons call, against the checkout at `dir`. */
async function rig(dir: string) {
  const t = await testContext();
  registerGit(t.router, t.ctx);
  const info = await t.repos.open(dir);
  const call = async <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
    const r = await t.call(method, { repoId: info.id, ...params });
    if (!r.ok) throw new Error(`${method}: ${JSON.stringify(r.error)}`);
    return r.result as T;
  };
  const changed = (pred: (s: EventMap['git.changed']) => boolean) =>
    eventually(
      () =>
        t.events.find((e) => e.topic === 'git.changed' && pred(e.data as GitStatus))?.data as
          | GitStatus
          | undefined,
      { timeoutMs: 4000, intervalMs: 50, what: 'a git.changed event' },
    );
  return { call, changed };
}

/** `main` and `theirs` both changed `files` (ours / theirs content by path); null deletes the file on that side. */
async function diverged(
  base: Record<string, string | Buffer>,
  ours: Record<string, string | Buffer | null>,
  theirs: Record<string, string | Buffer | null>,
): Promise<Repo> {
  const r = await newRepo({ 'k.txt': 'keep\n' });
  const put = async (files: Record<string, string | Buffer | null>, msg: string) => {
    for (const [f, s] of Object.entries(files)) {
      if (s === null) r.git('rm', '-q', f);
      else await writeFile(path.join(r.dir, f), s);
    }
    r.git('add', '.');
    r.git('commit', '-qm', msg);
  };
  await put(base, 'base');
  r.git('switch', '-q', '-c', 'theirs');
  await put(theirs, 'theirs');
  r.git('switch', '-q', 'main');
  await put(ours, 'ours');
  return r;
}

describe('the conflict resolver, end to end over the router', () => {
  it('resolves several hunks in several files, refuses the commit while one is left, then completes the merge', async () => {
    const r = await diverged(
      { 'a.txt': BODY, 'b.txt': 'one\ntwo\nthree\n' },
      {
        'a.txt': BODY.replace('line 2\n', 'line 2 O\n').replace('line 28\n', 'line 28 O\n'),
        'b.txt': 'one\nOURS\nthree\n',
      },
      {
        'a.txt': BODY.replace('line 2\n', 'line 2 T\n').replace('line 28\n', 'line 28 T\n'),
        'b.txt': 'one\nTHEIRS\nthree\n',
        'new.txt': 'n\n',
      },
    );
    const { call, changed } = await rig(r.dir);
    await call('git.status'); // the open review tab: starts the watcher
    const merge = await call<GitOpResult>('git.merge', { ref: 'theirs' });
    expect(merge.ok).toBe(false);
    expect(merge.status).toMatchObject({ operation: { kind: 'merge' }, counts: { conflicted: 2 } });

    const files = await call<ConflictFile[]>('git.conflicts');
    expect(files.map((f) => [f.path, f.kind])).toEqual([
      ['a.txt', 'both-modified'],
      ['b.txt', 'both-modified'],
    ]);
    expect(files[0]?.merged.match(/^<{7} /gm)).toHaveLength(2);

    const first = await call<GitOpResult>('git.resolve', { path: 'a.txt', content: BODY });
    expect(first).toMatchObject({
      ok: true,
      status: { counts: { conflicted: 1 }, operation: { kind: 'merge' } },
    });
    // The resolver reloads its list on this event.
    await changed((s) => s.counts.conflicted === 1);
    expect((await call<ConflictFile[]>('git.conflicts')).map((f) => f.path)).toEqual(['b.txt']);

    const early = await call<GitOpResult>('git.commit', { message: 'too early' });
    expect(early.ok).toBe(false);
    expect(early.stderr).toMatch(/unmerged files/);

    const second = await call<GitOpResult>('git.resolve', { path: 'b.txt', content: 'one\nBOTH\nthree\n' });
    // Every conflict is resolved, and the merge is still in progress: "Complete merge" is what ends it.
    expect(second.status).toMatchObject({ counts: { conflicted: 0 }, operation: { kind: 'merge' } });
    const message = second.status?.operation?.message;
    expect(message).toBe("Merge branch 'theirs'");

    const done = await call<GitOpResult>('git.commit', { message });
    expect(done.ok).toBe(true);
    expect(done.status?.operation).toBeUndefined();
    await changed((s) => !s.operation && s.clean);
    expect(r.git('log', '-1', '--format=%s|%P').trim().split('|')[1]?.split(' ')).toHaveLength(2);
    expect(await readFile(path.join(r.dir, 'b.txt'), 'utf8')).toBe('one\nBOTH\nthree\n');
  });

  it('works in a linked worktree, where the merge state is not under <checkout>/.git', async () => {
    const r = await diverged(
      { 'a.txt': 'one\ntwo\n' },
      { 'a.txt': 'one\nOURS\n' },
      { 'a.txt': 'one\nTHEIRS\n' },
    );
    const wt = `${r.dir}-wt`;
    r.git('worktree', 'add', '-q', '-b', 'feat', wt, 'main');
    const { call, changed } = await rig(wt);
    await call('git.status');
    const merge = await call<GitOpResult>('git.merge', { ref: 'theirs' });
    expect(merge.status).toMatchObject({ operation: { kind: 'merge' }, counts: { conflicted: 1 } });
    const solved = await call<GitOpResult>('git.resolve', { path: 'a.txt', content: 'one\nX\n' });
    expect(solved.status).toMatchObject({ counts: { conflicted: 0 }, operation: { kind: 'merge' } });
    const done = await call<GitOpResult>('git.commit', { message: solved.status?.operation?.message });
    expect(done.ok).toBe(true);
    await changed((s) => !s.operation && s.clean);
    // The main checkout was not touched.
    expect(await readFile(path.join(r.dir, 'a.txt'), 'utf8')).toBe('one\nOURS\n');
  });

  it('takes over a merge started in a terminal: diff3 markers, modify/delete both ways, add/add, rename/rename', async () => {
    const r = await diverged(
      { 'a.txt': 'one\ntwo\nthree\n', 'd.txt': 'x\ny\n', 'e.txt': 'x\ny\n', 'ren.txt': 'r1\nr2\nr3\nr4\n' },
      { 'a.txt': 'one\nOURS\nthree\n', 'd.txt': 'x\nours\n', 'e.txt': null, 'added.txt': 'ours\n' },
      { 'a.txt': 'one\nTHEIRS\nthree\n', 'd.txt': null, 'e.txt': 'x\ntheirs\n', 'added.txt': 'theirs\n' },
    );
    r.git('mv', 'ren.txt', 'ren-ours.txt');
    r.git('commit', '-qm', 'rename ours');
    r.git('switch', '-q', 'theirs');
    r.git('mv', 'ren.txt', 'ren-theirs.txt');
    r.git('commit', '-qm', 'rename theirs');
    r.git('switch', '-q', 'main');
    expect(() => r.git('-c', 'merge.conflictStyle=zdiff3', 'merge', 'theirs')).toThrow();

    const { call } = await rig(r.dir);
    const status = await call<GitStatus>('git.status');
    expect(status.operation).toMatchObject({ kind: 'merge', message: "Merge branch 'theirs'" });
    const files = await call<ConflictFile[]>('git.conflicts');
    const kinds = Object.fromEntries(files.map((f) => [f.path, f.kind]));
    expect(kinds).toEqual({
      'a.txt': 'both-modified',
      'added.txt': 'both-added',
      'd.txt': 'deleted-by-them',
      'e.txt': 'deleted-by-us',
      'ren.txt': 'both-deleted',
      'ren-ours.txt': 'added-by-us',
      'ren-theirs.txt': 'added-by-them',
    });
    expect(files.find((f) => f.path === 'a.txt')?.merged).toMatch(/^\|{7} /m);

    // What each button sends: text for the two text conflicts, a side for "Keep the file", remove for "Delete".
    const sends: Record<string, Record<string, unknown>> = {
      'a.txt': { content: 'one\nOURS\nTHEIRS\nthree\n' },
      'added.txt': { content: 'ours\ntheirs\n' },
      'd.txt': { content: '', side: 'ours' },
      'e.txt': { content: '', remove: true },
      'ren.txt': { content: '', remove: true },
      'ren-ours.txt': { content: '', remove: true },
      'ren-theirs.txt': { content: '', side: 'theirs' },
    };
    let left = files.length;
    for (const [file, params] of Object.entries(sends)) {
      const res = await call<GitOpResult>('git.resolve', { path: file, ...params });
      expect(res, file).toMatchObject({ ok: true, status: { counts: { conflicted: --left } } });
    }
    const done = await call<GitOpResult>('git.commit', { message: status.operation?.message });
    expect(done.ok).toBe(true);
    expect(r.git('ls-files').trim().split('\n')).toEqual([
      'a.txt',
      'added.txt',
      'd.txt',
      'k.txt',
      'ren-theirs.txt',
    ]);
    expect(await readFile(path.join(r.dir, 'd.txt'), 'utf8')).toBe('x\nours\n');
  });

  it('keeps CRLF line endings: the markers come with them and the resolved text is stored as sent', async () => {
    const r = await diverged(
      { 'w.txt': 'one\r\ntwo\r\nthree\r\n' },
      { 'w.txt': 'one\r\nOURS\r\nthree\r\n' },
      { 'w.txt': 'one\r\nTHEIRS\r\nthree\r\n' },
    );
    const { call } = await rig(r.dir);
    await call('git.merge', { ref: 'theirs' });
    const [f] = await call<ConflictFile[]>('git.conflicts');
    expect(f?.merged).toBe('one\r\n<<<<<<< HEAD\r\nOURS\r\n=======\r\nTHEIRS\r\n>>>>>>> theirs\r\nthree\r\n');
    expect(f?.binary).toBeUndefined();
    const res = await call<GitOpResult>('git.resolve', {
      path: 'w.txt',
      content: 'one\r\nOURS\r\nthree\r\n',
    });
    expect(res.status?.counts.conflicted).toBe(0);
    expect(await readFile(path.join(r.dir, 'w.txt'), 'utf8')).toBe('one\r\nOURS\r\nthree\r\n');
  });

  it('never sends a binary file through text: it is flagged, and keeping a side stores the exact bytes', async () => {
    const r = await diverged(
      { 'both.png': png(1), 'gone.png': png(1) },
      { 'both.png': png(2), 'gone.png': png(2) },
      { 'both.png': png(3), 'gone.png': null },
    );
    const { call } = await rig(r.dir);
    await call('git.merge', { ref: 'theirs' });
    const files = await call<ConflictFile[]>('git.conflicts');
    // Empty strings, not the bytes read as text; null still says which side has no file.
    expect(files).toEqual([
      { path: 'both.png', kind: 'both-modified', binary: true, base: '', ours: '', theirs: '', merged: '' },
      {
        path: 'gone.png',
        kind: 'deleted-by-them',
        binary: true,
        base: '',
        ours: '',
        theirs: null,
        merged: '',
      },
    ]);

    const both = await call<GitOpResult>('git.resolve', { path: 'both.png', content: '', side: 'theirs' });
    expect(both).toMatchObject({ ok: true, status: { counts: { conflicted: 1 } } });
    expect(await readFile(path.join(r.dir, 'both.png'))).toEqual(png(3));

    const kept = await call<GitOpResult>('git.resolve', { path: 'gone.png', content: '', side: 'ours' });
    expect(kept).toMatchObject({ ok: true, status: { counts: { conflicted: 0 } } });
    expect(await readFile(path.join(r.dir, 'gone.png'))).toEqual(png(2));
    expect(r.git('diff', '--cached', '--name-only').trim().split('\n')).toEqual(['both.png']);

    // A side that has no version of the file fails visibly and leaves the conflict in place.
    const r2 = await diverged({ 'x.png': png(1) }, { 'x.png': png(2) }, { 'x.png': null });
    const other = await rig(r2.dir);
    await other.call('git.merge', { ref: 'theirs' });
    const none = await other.call<GitOpResult>('git.resolve', { path: 'x.png', content: '', side: 'theirs' });
    expect(none.ok).toBe(false);
    expect(none.status?.counts.conflicted).toBe(1);
  });

  it('a file whose name is also a pattern is resolved alone: the files it would match stay as they are', async () => {
    // `[ab].png` as a git pattern also matches a.png; `[ab].txt` also matches a.txt and b.txt.
    const r = await diverged(
      { '[ab].png': png(1), 'a.png': png(1), '[ab].txt': 'base\n', 'a.txt': 'base\n', 'b.txt': 'base\n' },
      { '[ab].png': png(2), 'a.png': png(2), '[ab].txt': 'ours\n', 'a.txt': 'ours\n', 'b.txt': 'ours\n' },
      { '[ab].png': png(3), 'a.png': png(3), '[ab].txt': 'theirs\n', 'a.txt': 'theirs\n', 'b.txt': null },
    );
    const { call } = await rig(r.dir);
    await call('git.merge', { ref: 'theirs' });
    const unmerged = () => r.git('diff', '--name-only', '--diff-filter=U').trim().split('\n').sort();
    expect(unmerged()).toEqual(['[ab].png', '[ab].txt', 'a.png', 'a.txt', 'b.txt']);
    // What the user has in a.png right now must survive a choice made for the other file.
    const edited = Buffer.from([1, 2, 3, 0]);
    await writeFile(path.join(r.dir, 'a.png'), edited);

    const side = await call<GitOpResult>('git.resolve', { path: '[ab].png', content: '', side: 'theirs' });
    expect(side.ok).toBe(true);
    expect(await readFile(path.join(r.dir, '[ab].png'))).toEqual(png(3));
    expect(await readFile(path.join(r.dir, 'a.png'))).toEqual(edited);
    expect(unmerged()).toEqual(['[ab].txt', 'a.png', 'a.txt', 'b.txt']);

    const text = await call<GitOpResult>('git.resolve', { path: '[ab].txt', content: 'both\n' });
    expect(text.ok).toBe(true);
    expect(unmerged()).toEqual(['a.png', 'a.txt', 'b.txt']);

    // Deleting works on the one file too (b.txt was deleted on their side).
    const gone = await call<GitOpResult>('git.resolve', { path: 'b.txt', content: '', remove: true });
    expect(gone.ok).toBe(true);
    expect(unmerged()).toEqual(['a.png', 'a.txt']);
  });
});
