import { randomUUID } from 'node:crypto';
import { type ParsedParams, type RepoTaskSnapshot, type SessionTask, TASK_LIMITS } from '@aieditor/shared';
import { fail } from '../../core/errors.ts';

export type SavedTask = SessionTask & { id: string };
/** The tasks of one repository and its worktrees, as saved. */
export interface RepoTasks {
  /** Bumped by every committed change. Task revisions come from it, so none is used twice. */
  version: number;
  tasks: Record<string, SavedTask>;
  /** Newest first. */
  archived: SavedTask[];
  /** Earlier versions linked chats to tasks. Kept as saved, never added to: by session id. */
  links: Record<string, string>;
  /** The links an archived task had, by task id, put back on restore. */
  unlinked: Record<string, string[]>;
  /** Earlier versions showed a repository's only task in every chat. */
  sharedId?: string;
}
export type TaskChange = (tasks: RepoTasks) => RepoTasks | undefined;

export const noTasks = (): RepoTasks => ({ version: 0, tasks: {}, archived: [], links: {}, unlinked: {} });

export function taskSnapshot(records: Map<string, RepoTasks>): RepoTaskSnapshot {
  const versions: Record<string, number> = {};
  const snapshot: RepoTaskSnapshot = { versions, active: [], archived: [] };
  for (const [repoId, { version, tasks, archived }] of records) {
    versions[repoId] = version;
    for (const task of Object.values(tasks)) snapshot.active.push({ repoId, task });
    for (const task of archived) snapshot.archived.push({ repoId, task });
  }
  return snapshot;
}

const conflict = (): never => fail('conflict', 'The task changed. Review it and try again.');
function target(record: RepoTasks, revision: number, id?: string) {
  const task = id ? record.tasks[id] : Object.values(record.tasks).find((t) => t.revision === revision);
  if (!task || task.revision !== revision) return conflict();
  return task;
}

type TaskEdit = Pick<
  ParsedParams<'session.saveTask'>,
  'taskId' | 'revision' | 'title' | 'criteria' | 'completed'
>;

/** Add a task (no `taskId`) or save one at the revision the user saw. */
export function saveTask(record: RepoTasks, { taskId, revision, ...fields }: TaskEdit): SavedTask {
  const old = taskId === undefined ? undefined : target(record, revision ?? 0, taskId);
  // Large imports can be edited in place or trimmed, but cannot grow further.
  if (fields.criteria.length > Math.max(TASK_LIMITS.criteria, old?.criteria.length ?? 0))
    return fail('bad_request', `A task can have up to ${TASK_LIMITS.criteria} items.`);
  const task: SavedTask = {
    ...old,
    ...fields,
    id: old?.id ?? randomUUID(),
    sessionIds: old?.sessionIds ?? [],
    revision: ++record.version,
  };
  record.tasks[task.id] = task;
  if (!old) delete record.sharedId;
  return task;
}

export function archiveTask(record: RepoTasks, revision: number, id?: string) {
  const task = target(record, revision, id);
  const parents = Object.keys(record.links).filter((s) => record.links[s] === task.id);
  record.unlinked[task.id] = parents;
  for (const s of parents) delete record.links[s];
  delete record.tasks[task.id];
  record.archived.unshift(task);
  record.version++;
  return record;
}

export function restoreTask(record: RepoTasks, revision: number, id?: string) {
  const task = record.archived.find((t) => t.revision === revision && (!id || t.id === id));
  if (!task) return fail('conflict', 'The task archive changed.');
  if (!id && Object.keys(record.tasks).length) return conflict();
  record.archived = record.archived.filter((t) => t !== task);
  task.revision = ++record.version;
  record.tasks[task.id] = task;
  if (Object.keys(record.tasks).length > 1) delete record.sharedId;
  else if (!id) record.sharedId = task.id;
  for (const s of record.unlinked[task.id] ?? []) record.links[s] ??= task.id;
  delete record.unlinked[task.id];
  return record;
}

// Validate the full selection before committing. A restored or missing revision cancels the batch.
export function withoutArchivedTasks(
  records: Map<string, RepoTasks>,
  tasks: ParsedParams<'session.deleteArchivedTasks'>['tasks'],
) {
  const next = new Map(records);
  for (const { repoId, revision, taskId } of tasks) {
    const record = next.get(repoId);
    const task = record?.archived.find((t) => t.revision === revision && (!taskId || taskId === t.id));
    if (!record || !task)
      return fail('conflict', 'The task archive changed. Review your selection and try again.');
    const { [task.id]: _, ...unlinked } = record.unlinked;
    const { sharedId, ...rest } = record;
    next.set(repoId, {
      ...rest,
      version: record.version + 1,
      unlinked,
      archived: record.archived.filter((t) => t !== task),
      ...(sharedId && sharedId !== task.id ? { sharedId } : {}),
    });
  }
  return next;
}

/** Dropping a chat link never removes a task or changes an archived task's key. */
export function filterTaskLinks(record: RepoTasks, keep: (id: string) => boolean) {
  let changed = false;
  const previous = record.version;
  for (const task of [...Object.values(record.tasks), ...record.archived]) {
    const ids = task.sessionIds.filter(keep);
    if (ids.length === task.sessionIds.length) continue;
    changed = true;
    task.sessionIds = ids;
    if (record.tasks[task.id]) task.revision = ++record.version;
    const parents = record.unlinked[task.id];
    if (parents) record.unlinked[task.id] = parents.filter(keep);
  }
  for (const s of Object.keys(record.links)) if (!keep(s)) delete record.links[s];
  if (changed && record.version === previous) record.version++;
  return changed ? record : undefined;
}
