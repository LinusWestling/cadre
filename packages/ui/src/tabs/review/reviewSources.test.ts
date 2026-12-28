import { expect, it } from 'vitest';
import { ends, reverseEntry } from './comparison.ts';
import { reviewSources } from './reviewSources.ts';

const file = { path: 'src/new.ts', oldPath: 'lib/old.ts', status: 'renamed' as const, binary: false };

it('uses the displayed side and its own path for changes, the index and base comparisons', () => {
  expect(reviewSources(file, 'unstaged')).toEqual({
    before: { path: 'lib/old.ts', version: 'index' },
    after: { path: 'src/new.ts', version: 'worktree' },
  });
  expect(reviewSources(file, { head: 'h' })).toEqual({
    before: { path: 'lib/old.ts', version: { commit: 'h' } },
    after: { path: 'src/new.ts', version: 'index' },
  });
  expect(reviewSources(file, { base: 'main' })).toEqual({
    before: { path: 'lib/old.ts', version: { base: 'main' } },
    after: { path: 'src/new.ts', version: 'worktree' },
  });
});
it('swaps names together with the commit endpoints and never substitutes the working copy', () => {
  const query = { from: 'first', to: 'last' };
  const forward = reviewSources(file, query);
  expect(forward.before?.version).toEqual({ commit: 'first' });
  expect(forward.after?.version).toEqual({ commit: 'last' });
  const reversed = reviewSources({ ...reverseEntry(file), binary: false }, ends({ query, reversed: true }));
  expect(reversed).toEqual({ before: forward.after, after: forward.before });
  expect(reviewSources(file, { stash: 3 })).toMatchObject({
    before: { version: { stash: 3, parent: true } },
    after: { version: { stash: 3, parent: false } },
  });
});
it('skips missing sides and binary patches', () => {
  expect(reviewSources(file, { from: null, to: 'first' }).before).toBeUndefined();
  expect(reviewSources({ ...file, status: 'untracked' }, 'unstaged').before).toBeUndefined();
  expect(reviewSources({ ...file, status: 'deleted' }, { head: 'head' }).after).toBeUndefined();
  expect(reviewSources({ ...file, binary: true }, 'unstaged')).toEqual({
    before: undefined,
    after: undefined,
  });
});
