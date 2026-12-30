import type { SessionSummary } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { archiveDeletion } from '../deleteChats.ts';
import { archiveRows, archiveSelection, chatKey, taskKey } from './archiveList.ts';

const chat = (id: string, extra: Partial<SessionSummary> = {}) =>
  ({ id, title: id, archived: true, origin: 'user', ...extra }) as SessionSummary;
const task = (repoId: string, sessionIds: string[]) => ({
  repoId,
  task: { title: repoId, revision: 7, sessionIds, criteria: [], completed: false },
});
const a = chat('a');
const b = chat('b');
const linked = task('project', ['b', 'a']);
const standalone = task('other', []);
const later = task('later', ['b']);

it('shows each task once with the first matching chat and keeps tasks without visible chats', () => {
  expect(archiveRows([a, b], [linked, standalone, later])).toEqual([standalone, linked, a, later, b]);
  expect(archiveRows([], [linked, standalone])).toEqual([linked, standalone]);
  expect(archiveRows([b], [])).toEqual([b]);
});

it('limits deletion to visible matches and distinguishes chat IDs and task revisions across repositories', () => {
  const ids = ['a', 'b', taskKey(linked)];
  const keys = [chatKey('a'), taskKey(linked), chatKey('hidden'), taskKey(later)];
  const selected = archiveSelection(ids, [linked, standalone], keys);
  expect(selected).toEqual({ ids: ['a'], tasks: [linked] });
  expect(archiveDeletion([a, b], selected.ids, selected.tasks)?.title).toBe(
    '1 archived chat and 1 archived task',
  );
});

it('counts chat descendants but excludes sub-agents and protects chats with active children', () => {
  const all = [
    a,
    b,
    chat('child', { parentId: 'a' }),
    chat('lane', { parentId: 'a', origin: 'subagent' }),
    chat('active', { parentId: 'b', archived: false }),
  ];
  expect(archiveDeletion(all, ['b'])).toBeNull();
  const mixed = archiveDeletion(all, ['a', 'b'], [linked, standalone]);
  expect(mixed?.ids).toEqual(['a']);
  expect(mixed?.title).toBe('2 archived chats and 2 archived tasks');
  expect(mixed?.body).toContain('active sub-sessions');
  const onlyTask = archiveDeletion(all, ['b'], [standalone]);
  expect(onlyTask?.ids).toEqual([]);
  expect(onlyTask?.title).toBe('“other”');
  expect(onlyTask?.body).toContain('Chats, files and active tasks stay');
});
