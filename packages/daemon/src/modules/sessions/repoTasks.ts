import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { METHODS, type SessionSummary, type SessionTask, TASK_LIMITS } from '@aieditor/shared';
import { z } from 'zod';
import { fail } from '../../core/errors.ts';
import { repoIdFor } from '../repos/index.ts';
import { listCheckouts } from '../worktrees/index.ts';

/** A deletion keeps its version so an old editor cannot recreate or overwrite the task. */
export type TaskRecord = SessionTask | { revision: number };
export type TaskChange = (task: SessionTask | undefined) => TaskRecord | undefined;

// A partial record is neither a deletion nor an empty task. Reject the entire snapshot.
const revision = z.number().int().positive();
const { title, criteria, completed } = METHODS['session.setTask'].params.shape;
export const taskFile = z.record(
  z.string().min(1),
  z.union([
    z.strictObject({ revision }),
    z.strictObject({
      revision,
      title,
      criteria,
      completed,
      sessionIds: z.array(z.string()),
      mergedTitles: z.array(z.string()).optional(),
    }),
  ]),
);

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
export function migrateTasks(records: Map<string, TaskRecord>, sessions: SessionSummary[]): boolean {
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
      ...current,
      ...(titles.size ? { mergedTitles: [...titles] } : {}),
      completed: tasks.every((t) => t.completed) && (tasks.length === 1 || criteria.every((c) => c.met)),
      criteria: tasks.length === 1 ? current.criteria : criteria,
      sessionIds: [...ids],
      revision: tasks.length === 1 ? revision : revision + 1,
    });
  }
  // A crash between saving the task and removing/creating a chat can leave a stale link.
  let changed = legacy.size > 0;
  for (const [repo, record] of records) {
    if (!('title' in record)) continue;
    const sessionIds = record.sessionIds.filter((id) => parents.get(id) === repo);
    if (sessionIds.length !== record.sessionIds.length) {
      records.set(repo, { ...record, sessionIds, revision: record.revision + 1 });
      changed = true;
    }
  }
  return changed;
}
