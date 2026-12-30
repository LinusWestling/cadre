import type { RepoTaskSnapshot, SessionSummary } from '@aieditor/shared';

export type ArchivedTasks = RepoTaskSnapshot['archived'];
export const chatKey = (id: string) => `chat:${id}`;
export const taskKey = ({ repoId, task }: ArchivedTasks[number]) => `task:${repoId}:${task.revision}`;

// Tasks have no archive timestamp. Keep the existing chat order, placing a task once,
// before its first linked root. Standalone tasks remain reachable even after chat deletion.
export function archiveRows(roots: SessionSummary[], tasks: ArchivedTasks) {
  if (!roots.length) return tasks;
  const positions = new Map(roots.map((s, i) => [s.id, i]));
  const before = new Map<number, ArchivedTasks>();
  for (const entry of tasks) {
    let pos = roots.length;
    for (const id of entry.task.sessionIds) pos = Math.min(pos, positions.get(id) ?? roots.length);
    const group = before.get(pos) ?? [];
    group.push(entry);
    before.set(pos, group);
  }
  const rows: (SessionSummary | ArchivedTasks[number])[] = [...(before.get(roots.length) ?? [])];
  for (const [i, s] of roots.entries()) rows.push(...(before.get(i) ?? []), s);
  return rows;
}

export function archiveSelection(chatIds: string[], tasks: ArchivedTasks, keys: string[]) {
  const picked = new Set(keys);
  return {
    ids: chatIds.filter((id) => picked.has(chatKey(id))),
    tasks: tasks.filter((entry) => picked.has(taskKey(entry))),
  };
}
