import type { ConflictFile, GitStatus } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FileChoice } from './ConflictParts.tsx';
import { ConflictView } from './ConflictView.tsx';

vi.mock('../../state/app.tsx', () => ({ useApp: () => ({ repo: { id: 'r' } }) }));
vi.mock('../../api/context.ts', () => ({ useApiContext: () => ({ toast: () => {} }) }));
vi.mock('../../api/hooks.ts', () => ({
  useRpc: () => ({ data: [], error: undefined, loading: false, reload: () => {} }),
  useEvent: () => {},
}));
vi.mock('./useDiffSet.ts', () => ({ useNarrow: () => false }));

const merging: GitStatus = {
  repoId: 'r',
  branch: { branch: 'main', oid: 'abc', upstream: null, ahead: 0, behind: 0 },
  entries: [{ path: 'a.ts', index: 'modified', worktree: 'unmodified' }],
  counts: { staged: 1, unstaged: 0, untracked: 0, conflicted: 0 },
  clean: false,
  at: '',
  operation: { kind: 'merge', message: "Merge branch 'feat'" },
};

/**
 * `.empty` is placed absolutely (inset 0). Straight inside the panel it is sized by the whole tab body and
 * lies on top of the sidebar, so "Complete merge" and "Abort merge" could not be pressed: it has to sit in
 * its own positioned box (`.fill`).
 */
const boxed = (html: string) => {
  expect(html).toContain('class="empty');
  expect(html).not.toMatch(/<section[^>]*>\s*<div class="empty/);
  expect(html.match(/<div class="empty/g)).toHaveLength(
    html.match(/<div class="fill"><div class="empty/g)?.length ?? 0,
  );
};

describe('conflict resolver states without an editor', () => {
  it('keeps "All conflicts are resolved" inside the main panel, off the Complete merge button', () => {
    const html = renderToStaticMarkup(
      createElement(ConflictView, { status: merging, run: async () => undefined, onAskAgent: () => {} }),
    );
    expect(html).toContain('All conflicts are resolved');
    boxed(html);
    const complete = html.match(/<button[^>]*data-testid="complete-merge"[^>]*>/)?.[0];
    expect(complete).toBeDefined();
    expect(complete).not.toContain('disabled');
  });

  const file = (over: Partial<ConflictFile>): ConflictFile => ({
    path: 'gone.png',
    kind: 'deleted-by-them',
    base: 'x',
    ours: 'y',
    theirs: null,
    merged: 'y',
    ...over,
  });
  const choice = (f: ConflictFile, busy = false) =>
    renderToStaticMarkup(createElement(FileChoice, { file: f, busy, onKeep: () => {}, onDelete: () => {} }));
  const buttons = (html: string) =>
    [...html.matchAll(/data-testid="([^"]+)"[^>]*>([^<]+)</g)].map((m) => `${m[1]}: ${m[2]}`);

  it('offers the file that exists, or its deletion, for a conflict that is not about text', () => {
    const kept = choice(file({}));
    boxed(kept);
    expect(buttons(kept)).toEqual(['keep-file-ours: Keep the file', 'delete-file: Delete the file']);
    expect(buttons(choice(file({ kind: 'deleted-by-us', ours: null, theirs: 'y' })))).toEqual([
      'keep-file-theirs: Keep the file',
      'delete-file: Delete the file',
    ]);
    expect(buttons(choice(file({ kind: 'both-deleted', ours: null, theirs: null })))).toEqual([
      'delete-file: Delete the file',
    ]);
  });

  it('offers either side of a binary file changed on both, and nothing while an action runs', () => {
    const both = file({ kind: 'both-modified', binary: true, base: '', ours: '', theirs: '', merged: '' });
    const html = choice(both);
    expect(html).toContain('Binary file changed on both sides');
    expect(buttons(html)).toEqual(['keep-file-ours: Keep yours', 'keep-file-theirs: Keep incoming']);
    expect(choice(both, true).match(/<button[^>]*disabled/g)).toHaveLength(2);
  });
});
