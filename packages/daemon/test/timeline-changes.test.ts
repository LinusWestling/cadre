import type { ChatItem, SessionSummary } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { recentPatch } from '../src/modules/sessions/timeline.ts';

const edit = (id: string, path: string, reverted = false): ChatItem =>
  ({
    kind: 'tool',
    id,
    at: 'x',
    toolCall: {
      id,
      kind: 'edit',
      title: `Edit ${path}`,
      status: 'completed',
      startedAt: 'x',
      changes: [{ path, additions: 2, deletions: 1, revertible: true, reverted }],
    },
  }) as unknown as ChatItem;

it('the summary says what the session’s edits changed, and drops it once they are all reverted', () => {
  const items = [edit('1', 'a.ts'), edit('2', 'a.ts'), edit('3', 'b.ts')];
  const patch = recentPatch(items, {} as SessionSummary);
  expect(patch?.changes).toEqual({ files: 2, additions: 6, deletions: 3 });
  const summary = { ...patch } as SessionSummary;
  expect(recentPatch(items, summary)).toBeNull();
  const reverted = [edit('1', 'a.ts', true), edit('2', 'a.ts', true), edit('3', 'b.ts', true)];
  expect(recentPatch(reverted, summary)).toMatchObject({ changes: undefined });
});
