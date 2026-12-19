import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  METHODS,
  type ParsedParams,
  type RepoTaskSnapshot,
  type SessionSummary,
  type SessionTask,
  TASK_LIMITS,
} from '@aieditor/shared';
import { z } from 'zod';
import { fail } from '../../core/errors.ts';
import { repoIdFor } from '../repos/index.ts';
import { listCheckouts } from '../worktrees/index.ts';

/** Archive and deletion both leave a version so an old editor cannot overwrite the next task. */
type TaskRecord = SessionTask | { revision: number };
export interface RepoTasks {
  current: TaskRecord;
  archived: SessionTask[];
}
export type TaskChange = (tasks: RepoTasks) => RepoTasks | undefined;

const revision = z.number().int().positive();
const { title, criteria, completed } = METHODS['session.setTask'].params.shape;
const task = z.strictObject({
  revision,
  title,
  criteria,
  completed,
  sessionIds: z.array(z.string()),
  mergedTitles: z.array(z.string()).optional(),
});
const current = z.union([z.strictObject({ revision }), task]);
// A partial record is neither a deletion nor an empty task. Reject the entire snapshot.
// Archived revisions are immutable keys, newest first and strictly behind the current version.
export const taskFile = z.record(
  z.string().min(1),
  z.union([
    current.transform((current): RepoTasks => ({ current, archived: [] })),
    z
      .strictObject({ current, archived: z.array(task) })
      .refine(({ current, archived }) =>
        archived.every((t, i) => t.revision < (archived[i - 1] ?? current).revision),
      ),
  ]),
);

/** Keep the original file format for repositories without an archive. */
export function taskData(records: Map<string, RepoTasks>) {
  return Object.fromEntries(
    [...records].map(([repo, tasks]) => [repo, tasks.archived.length ? tasks : tasks.current]),
  );
}

export function taskSnapshot(records: Map<string, RepoTasks>): RepoTaskSnapshot {
  const snapshot: RepoTaskSnapshot = { active: [], archived: [] };
  for (const [repoId, { current, archived }] of records) {
    if ('title' in current) snapshot.active.push({ repoId, task: current });
    for (const task of archived) snapshot.archived.push({ repoId, task });
  }
  return snapshot;
}

export function archiveTask({ current, archived }: RepoTasks, revision: number): RepoTasks {
  if (!('title' in current) || current.revision !== revision)
    return fail('conflict', 'This task changed. Reopen it before archiving.');
  return { current: { revision: revision + 1 }, archived: [current, ...archived] };
}

// Validate the full selection before committing. A restored or missing revision cancels the batch.
export function withoutArchivedTasks(
  records: Map<string, RepoTasks>,
  tasks: ParsedParams<'session.deleteArchivedTasks'>['tasks'],
) {
  const targets = new Map<string, Set<number>>();
  for (const { repoId, revision } of tasks) {
    const ids = targets.get(repoId) ?? new Set<number>();
    ids.add(revision);
    targets.set(repoId, ids);
  }
  const next = new Map(records);
  for (const [repo, ids] of targets) {
    const record = records.get(repo);
    const archived = record?.archived.filter((task) => !ids.has(task.revision));
    if (!record || !archived || record.archived.length - archived.length !== ids.size)
      return fail('conflict', 'The task archive changed. Review your selection and try again.');
    next.set(repo, { current: record.current, archived });
  }
  return next;
}

export function restoreTask({ current, archived }: RepoTasks, revision: number): RepoTasks {
  if ('title' in current) return fail('conflict', 'Archive the active task before restoring another.');
  const task = archived.find((t) => t.revision === revision);
  if (!task) return fail('conflict', 'This task is no longer in the archive.');
  return {
    current: { ...task, revision: current.revision + 1 },
    archived: archived.filter((t) => t !== task),
  };
}

/** Dropping a chat link never removes a task or changes an archived task's key. */
export function filterTaskLinks(
  { current, archived }: RepoTasks,
  keep: (id: string) => boolean,
): RepoTasks | undefined {
  function filter(task: SessionTask) {
    const sessionIds = task.sessionIds.filter(keep);
    return sessionIds.length === task.sessionIds.length ? task : { ...task, sessionIds };
  }
  const active = 'title' in current ? filter(current) : current;
  const saved = archived.map(filter);
  if (active === current && saved.every((t, i) => t === archived[i])) return;
  return {
    current: active === current ? current : { ...active, revision: current.revision + 1 },
    archived: saved,
  };
}

export const taskRepo = (s: SessionSummary) => s.taskRepoId ?? s.repoId;
export const taskParent = (s: SessionSummary) => !s.parentId && s.origin === 'user';

/** Git lists the main checkout (or the bare repository itself) first, even from a linked checkout. */
export async function mainTaskRepo(
  repoId: string,
  cwd: string,
  source: 'project' | 'legacy-chat' = 'project',
): Promise<string> {
  const project = repoIdFor(cwd) === repoId;
  if (!project && source === 'project') return repoId;
  const gitFile = await stat(path.join(cwd, '.git')).catch(() => undefined);
  if (!gitFile || (project && !gitFile.isFile())) return repoId;
  const checkouts = await listCheckouts(cwd).catch(() => []);
  const main = checkouts[0];
  // An old project may have fallen off the recent list. Only trust a sibling if Git still lists it.
  if (!main || (!project && !checkouts.some((c) => repoIdFor(c.path) === repoId))) return repoId;
  return repoIdFor(await realpath(main.path).catch(() => main.path));
}

export function overlapsOffer(
  offer: NonNullable<SessionSummary['taskOffer']>,
  additions: SessionTask['criteria'],
) {
  const proposed = new Set(offer.criteria.map((text) => text.toLowerCase()));
  return additions.some((c) => proposed.has(c.text.toLowerCase()));
}

export function withTask(s: SessionSummary, record: TaskRecord): SessionSummary {
  const { task, taskOffer, ...summary } = s;
  // Verification, handoffs and unrelated additions can continue while the user considers extra scope.
  const keepOffer =
    taskOffer &&
    task &&
    'title' in record &&
    task.title === record.title &&
    task.completed === record.completed &&
    record.criteria.length + taskOffer.criteria.length <= TASK_LIMITS.criteria &&
    !overlapsOffer(taskOffer, record.criteria.slice(task.criteria.length)) &&
    task.criteria.every((c, i) => c.text === record.criteria[i]?.text);
  return {
    ...summary,
    ...(keepOffer ? { taskOffer: { ...taskOffer, revision: record.revision } } : {}),
    taskRevision: record.revision,
    ...(taskParent(s) && 'title' in record ? { task: record } : {}),
  };
}

export function editTask(
  s: SessionSummary,
  task: SessionTask | undefined,
  revision: number,
  changes: Pick<SessionTask, 'title' | 'criteria' | 'completed'> | null,
  parentId: string,
): TaskRecord {
  if ((s.taskRevision ?? 0) !== revision || (!task && !changes))
    return fail('conflict', 'This task changed. Reopen it to see the latest criteria.');
  if (!changes) return { revision: revision + 1 };
  const { title, criteria, completed } = changes;
  // Large imports can be edited in place or trimmed, but cannot grow further.
  if (criteria.length > Math.max(TASK_LIMITS.criteria, task?.criteria.length ?? 0))
    return fail('bad_request', `A task can have up to ${TASK_LIMITS.criteria} criteria.`);
  // Hub edits go through the same bounds and normalization as device edits.
  const parsed = METHODS['session.setTask'].params.safeParse({
    sessionId: s.id,
    revision,
    title,
    criteria,
    completed,
  });
  if (!parsed.success) return fail('bad_request', 'Check the task name, criteria and evidence.');
  const sessionIds = task?.sessionIds ?? [];
  return {
    ...task,
    title: parsed.data.title,
    criteria: parsed.data.criteria,
    completed,
    revision: revision + 1,
    sessionIds: sessionIds.includes(parentId) ? sessionIds : [...sessionIds, parentId],
  };
}

/** Import the former per-chat records only once. A saved task or deletion wins over stale session files. */
export function migrateTasks(records: Map<string, RepoTasks>, sessions: SessionSummary[]): boolean {
  const legacy = new Map<string, SessionTask[]>();
  const parents = new Map<string, string>();
  // The newest unfinished task supplies the name and current chat. Keep all distinct evidence.
  sessions.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id));
  for (const s of sessions) {
    if (!taskParent(s)) continue;
    const repo = taskRepo(s);
    parents.set(s.id, repo);
    if (!s.task || records.has(repo)) continue;
    const tasks = legacy.get(repo) ?? [];
    tasks.push(s.task);
    legacy.set(repo, tasks);
  }
  for (const [repo, tasks] of legacy) {
    const current = tasks.findLast((task) => !task.completed) ?? tasks.at(-1);
    if (!current) continue;
    const titles = new Set<string>();
    const criteria: SessionTask['criteria'] = [];
    const seen = new Set<string>();
    const ids = new Set<string>();
    let revision = 0;
    for (const task of [...tasks.filter((t) => t !== current), current]) {
      revision = Math.max(revision, task.revision);
      if (task.title !== current.title) titles.add(task.title);
      for (const criterion of task.criteria) {
        const key = JSON.stringify([criterion.text, criterion.met, criterion.evidence]);
        if (!seen.has(key)) criteria.push(criterion);
        seen.add(key);
      }
      for (const id of task.sessionIds) if (parents.get(id) === repo) ids.add(id);
    }
    records.set(repo, {
      archived: [],
      current: {
        ...current,
        ...(titles.size ? { mergedTitles: [...titles] } : {}),
        completed: tasks.every((t) => t.completed) && (tasks.length === 1 || criteria.every((c) => c.met)),
        criteria: tasks.length === 1 ? current.criteria : criteria,
        sessionIds: [...ids],
        revision: tasks.length === 1 ? revision : revision + 1,
      },
    });
  }
  // A crash between saving the task and removing/creating a chat can leave a stale link.
  let changed = legacy.size > 0;
  for (const [repo, record] of records) {
    const updated = filterTaskLinks(record, (id) => parents.get(id) === repo);
    if (updated) {
      records.set(repo, updated);
      changed = true;
    }
  }
  return changed;
}
