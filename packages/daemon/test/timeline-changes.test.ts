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

const plan = (id: string, statuses: Array<'pending' | 'in_progress' | 'completed'>): ChatItem => ({
  kind: 'plan',
  id,
  at: 'x',
  entries: statuses.map((status, i) => ({
    content: `Step ${i + 1}`,
    status,
    ...(i === 2 ? { activeForm: 'Writing the relay tests' } : {}),
  })),
});

it('the summary carries the latest plan’s progress, and keeps it when the plan scrolls out', () => {
  const first = plan('p1', ['completed', 'in_progress', 'pending']);
  const latest = plan('p2', [
    'completed',
    'completed',
    'in_progress',
    'pending',
    'pending',
    'pending',
    'pending',
  ]);
  const patch = recentPatch([first, edit('1', 'a.ts'), latest], {} as SessionSummary);
  expect(patch?.plan).toEqual({ done: 2, total: 7, current: 3, step: 'Writing the relay tests' });
  const summary = { ...patch } as SessionSummary;
  expect(recentPatch([first, edit('1', 'a.ts'), latest], summary)).toBeNull();
  expect(recentPatch([edit('1', 'a.ts')], summary)).toBeNull();
  const finished = plan('p3', ['completed', 'completed']);
  expect(recentPatch([finished], summary)?.plan).toEqual({ done: 2, total: 2, current: 0 });
});
