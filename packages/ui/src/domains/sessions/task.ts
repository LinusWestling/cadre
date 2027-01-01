import type { RepoTaskSnapshot, SessionSummary, SessionTask } from '@aieditor/shared';
import { sidebarSessions } from './subagents.ts';

/** What the user can change in a task. */
export type TaskFields = Pick<SessionTask, 'title' | 'criteria' | 'completed'>;
export type TaskItem = SessionTask['criteria'][number];

export const newItem = (text: string): TaskItem => ({ text, met: false, evidence: '' });

/** Worktrees opened as projects of their own share the list of their main checkout. */
export const taskRepo = (s: Pick<SessionSummary, 'taskRepoId' | 'repoId'>) => s.taskRepoId ?? s.repoId;

export function taskStatus(task: Pick<SessionTask, 'criteria'>) {
  const total = task.criteria.length;
  const next = task.criteria.find((c) => !c.met);
  const count = task.criteria.filter((c) => c.met).length;
  return { count, total, next, ready: total > 0 && !next };
}

export function tasksIn(repoId: string, active: RepoTaskSnapshot['active']) {
  const all = active.filter((entry) => entry.repoId === repoId).map((entry) => entry.task);
  return { open: all.filter((t) => !t.completed), finished: all.filter((t) => t.completed) };
}

/** Repositories to list for their open tasks alone: no chat in the sidebar leads to them. */
export function reposWithoutChats(sessions: SessionSummary[], active: RepoTaskSnapshot['active']) {
  const reached = new Set(sidebarSessions(sessions.filter((s) => !s.archived)).map(taskRepo));
  return new Set(active.flatMap(({ repoId, task }) => (task.completed || reached.has(repoId) ? [] : repoId)));
}

/* ---------- one change each; every one can be applied again to a newer version of the task ---------- */

export type TaskChange = (task: TaskFields) => TaskFields;

/** Items have no id. The place says which one, unless the list changed: then the text does. */
function find(items: TaskItem[], index: number, text: string) {
  return items[index]?.text === text ? index : items.findIndex((c) => c.text === text);
}

function editItem(index: number, text: string, edit: (item: TaskItem) => TaskItem[]): TaskChange {
  return (t) => {
    const at = find(t.criteria, index, text);
    return at < 0 ? t : { ...t, criteria: t.criteria.flatMap((c, i) => (i === at ? edit(c) : [c])) };
  };
}

export const change = {
  title:
    (title: string): TaskChange =>
    (t) => ({ ...t, title }),
  completed:
    (completed: boolean): TaskChange =>
    (t) => ({ ...t, completed }),
  add:
    (text: string): TaskChange =>
    (t) => ({ ...t, criteria: [...t.criteria, newItem(text)] }),
  tick: (index: number, text: string, met: boolean) => editItem(index, text, (c) => [{ ...c, met }]),
  text: (index: number, text: string, next: string) => editItem(index, text, (c) => [{ ...c, text: next }]),
  remove: (index: number, text: string) => editItem(index, text, () => []),
  /** Undo a removal. */
  insert:
    (index: number, item: TaskItem): TaskChange =>
    (t) => ({ ...t, criteria: t.criteria.toSpliced(index, 0, item) }),
};
