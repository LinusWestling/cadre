import type { GitDiffFile, MethodParams } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { type DiffBatch, type DiffTarget, reviewDiffs } from './reviewDiffs.ts';

const target = (path: string): DiffTarget => ({ path, side: 'unstaged' });
const file = (path: string, additions = 1): GitDiffFile => ({
  path,
  status: 'modified',
  binary: false,
  additions,
  deletions: 0,
  hunks: [],
});
function setup(targets: DiffTarget[]) {
  const api = new FakeApi();
  api.setState('open');
  const calls: {
    params: MethodParams<'git.diff'>;
    finish: (files: GitDiffFile[]) => void;
    fail: (e: Error) => void;
  }[] = [];
  api.answer('git.diff', (params) => new Promise((finish, fail) => calls.push({ params, finish, fail })));
  const batches: DiffBatch[] = [];
  const queue = reviewDiffs(api, 'repo', 'main', targets, (batch) => batches.push(batch));
  return { calls, batches, queue };
}
it('loads the selected patch first, promotes a later click and drains the remaining batches', async () => {
  const targets = Array.from({ length: 80 }, (_, i) => target(String(i)));
  const { queue, calls, batches } = setup(targets);
  queue.select(target('79'));
  expect(calls.map((c) => c.params)).toEqual([{ repoId: 'repo', path: '79' }]);
  calls[0]!.finish([file('79')]);
  await flush();
  expect(calls[1]?.params.paths).toHaveLength(24);
  queue.select(target('65'));
  expect(calls[2]?.params.path).toBe('65');
  calls[2]!.finish([file('65')]);
  await flush();
  expect(batches[1]?.results.get('65')).toEqual(file('65'));
  for (let i = 1; i < calls.length; i++) {
    if (i === 2) continue;
    const paths = calls[i]!.params.paths!;
    expect(paths.length).toBeLessThanOrEqual(24);
    calls[i]!.finish(paths.map((p) => file(p)));
    await flush();
  }
  const all = batches.flatMap((b) => [...b.results.keys()]);
  expect(all).toHaveLength(80);
  expect(new Set(all).size).toBe(80);
  queue.select(target('65'));
  expect(calls).toHaveLength(6);
});
it('keeps the priority result if an older batch for that same file completes last', async () => {
  const { queue, calls, batches } = setup(['a', 'b', 'c'].map(target));
  queue.select(target('a'));
  calls[0]!.finish([file('a')]);
  await flush();
  queue.select(target('b'));
  queue.select(target('b'));
  expect(calls).toHaveLength(3);
  calls[2]!.finish([file('b', 8)]);
  await flush();
  calls[1]!.finish([file('b'), file('c')]);
  await flush();
  expect(batches.map((b) => [...b.results.values()])).toEqual([[file('a')], [file('b', 8)], [file('c')]]);
});
it('keeps staged and base rename pairs intact, continues after failure and ignores a retired checkout', async () => {
  const staged = { path: 'a', oldPath: 'old', side: 'staged' } as const;
  const { queue, calls, batches } = setup([staged, target('a'), target('b')]);
  queue.select(staged);
  expect(calls[0]?.params).toEqual({ repoId: 'repo', staged: true, paths: ['a', 'old'] });
  calls[0]!.fail(new Error('failed'));
  await flush();
  expect(batches[0]?.results.get('a')).toBeInstanceOf(Error);
  expect(calls[1]?.params.paths).toEqual(['a', 'b']);
  queue.stop();
  calls[1]!.finish([file('a'), file('b')]);
  await flush();
  expect(batches).toHaveLength(1);
  const base = { ...staged, side: 'base' } as const;
  const next = setup([base]);
  next.queue.select(base);
  expect(next.calls[0]?.params).toEqual({ repoId: 'repo', base: 'main', paths: ['a', 'old'] });
});
it('bounds rapid clicks and gives the next available slot to the latest file', async () => {
  const { queue, calls } = setup(['a', 'b', 'c', 'd'].map(target));
  for (const path of ['a', 'b', 'c', 'd']) queue.select(target(path));
  expect(calls).toHaveLength(2);
  calls[0]!.finish([file('a')]);
  await flush();
  expect(calls[2]?.params.path).toBe('d');
  queue.stop();
});
it('sends the same immutable endpoints for foreground and background reads', async () => {
  const api = new FakeApi();
  api.setState('open');
  const compare = { from: 'a'.repeat(40), to: 'b'.repeat(40) };
  const seen: MethodParams<'git.diff'>[] = [];
  api.answer('git.diff', async (q) => {
    seen.push(q);
    return [];
  });
  const queue = reviewDiffs(
    api,
    'repo',
    compare,
    ['one', 'two'].map((path) => ({ path, side: 'base' })),
    () => {},
  );
  queue.select({ path: 'two', side: 'base' });
  await flush();
  expect(seen).toEqual(['two', 'one'].map((path) => ({ repoId: 'repo', path, compare })));
  queue.stop();
});
