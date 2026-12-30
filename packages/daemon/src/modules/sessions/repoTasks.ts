import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { METHODS, type SessionSummary, type SessionTask, TASK_LIMITS } from '@aieditor/shared';

import { fail } from '../../core/errors.ts';
import { repoIdFor } from '../repos/index.ts';
import { listCheckouts } from '../worktrees/index.ts';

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

type TaskRecord = SessionTask | { revision: number };
export function withTask(s: SessionSummary, record: TaskRecord): SessionSummary {
  const { task, taskOffer, ...summary } = s;
  // Verification, handoffs and unrelated additions can continue while the user considers extra scope.
  const keepOffer =
    taskOffer &&
    task &&
    'title' in record &&
    task.id === record.id &&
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
