import { type GitTaskResult, PROVIDERS, type SessionSummary, type SessionTask } from '@aieditor/shared';
import { samePath } from '../../state/checkout.ts';
import { isLive } from './archive.ts';
import { below, buildTree } from './list.ts';

export const canTrack = (s: SessionSummary) => !s.parentId && s.origin === 'user';

/** The task lives on the first chat, even if it is archived. Only linked parents get the header. */
export function taskFor(s: SessionSummary, sessions: readonly SessionSummary[]) {
  if (!canTrack(s)) return;
  return s.task ?? sessions.find((p) => p.repoId === s.repoId && p.task?.sessionIds.includes(s.id))?.task;
}

export const taskProgress = (task: SessionTask, compact = false) => {
  const count = task.criteria.filter((c) => c.met).length;
  const total = task.criteria.length;
  return compact ? `${count}/${total}` : `${count} of ${total} ${total === 1 ? 'criterion' : 'criteria'} met`;
};

export function taskRowText(task: SessionTask, chatTitle: string, folded: boolean) {
  const progress = `${task.completed ? 'Completed' : 'Task'} · ${taskProgress(task, true)}`;
  return folded || task.title === chatTitle ? progress : `${progress} · ${chatTitle}`;
}

export function taskParents(task: SessionTask, byId: ReadonlyMap<string, SessionSummary>) {
  const parents = task.sessionIds.flatMap((id) => byId.get(id) ?? []);
  const current = parents.findLast((s) => !s.archived) ?? parents.at(-1);
  return { parents, current };
}

export function lastHandoff(parents: SessionSummary[]) {
  const to = parents.at(-1);
  const from = parents.find((s) => s.id === to?.handoffFromId);
  if (!to || !from) return;
  const checkout = samePath(from.worktreePath, to.worktreePath) ? 'Same checkout' : 'Separate checkout';
  return `${PROVIDERS[from.provider].label} → ${PROVIDERS[to.provider].label} · ${checkout}`;
}

/** A snapshot the user can explicitly attach. Never check a criterion or complete a task from a run. */
export function checkEvidence(s: SessionSummary, result: GitTaskResult | undefined) {
  if (!result || result.blocked || result.checks.state !== 'passed') return;
  const scripts = result.checks.scripts.map((script) => script.name).join(', ');
  return [PROVIDERS[s.provider].label, 'Checks passed', scripts, result.branch, result.revision.slice(0, 10)]
    .filter(Boolean)
    .join(' · ');
}

/**
 * One task row, on the current parent. Keep an older chat accessible separately while it has live
 * work or requests. Archived chats stay individually available for deletion.
 */
export function taskRows(sessions: SessionSummary[], selected: string | null, requests: readonly string[]) {
  const owners = sessions.filter((s) => s.task);
  if (!owners.length) return { rows: sessions, selected };
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const tree = buildTree(sessions);
  const pending = new Set(requests);
  const tasks = new Map<string, SessionTask>();
  const hidden = new Set<string>();
  for (const owner of owners) {
    const task = owner.task;
    if (!task) continue;
    const { parents, current } = taskParents(task, byId);
    if (!current) continue;
    tasks.set(current.id, task);
    for (const p of parents) {
      if (p === current || p.archived) continue;
      const branch = [p, ...below(tree, p.id)];
      if (branch.some((s) => isLive(s) || s.state === 'login-needed' || pending.has(s.id))) continue;
      for (const s of branch) {
        hidden.add(s.id);
        if (selected === s.id) selected = current.id;
      }
    }
  }
  const rows: SessionSummary[] = sessions
    .filter((s) => !hidden.has(s.id))
    .map((s) => {
      const task = tasks.get(s.id);
      if (task === s.task) return s;
      const { task: _stored, ...chat } = s;
      return task ? { ...chat, task } : chat;
    });
  return { rows, selected };
}
