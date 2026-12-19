import { type GitTaskResult, PROVIDERS, type SessionSummary, type SessionTask } from '@aieditor/shared';
import { samePath } from '../../state/checkout.ts';
import { isLive } from './archive.ts';
import { below, buildTree } from './list.ts';

export function proposedTask({ title, criteria, revision }: NonNullable<SessionSummary['taskOffer']>) {
  return {
    title,
    revision,
    completed: false,
    criteria: criteria.map((text) => ({ text, met: false, evidence: '' })),
  };
}

export const canTrack = (s: SessionSummary) => !s.parentId && s.origin === 'user';
const taskRepo = (s: SessionSummary) => s.taskRepoId ?? s.repoId;

/** A repository task is visible even from a parent that hasn't contributed to it yet. */
export function taskFor(s: SessionSummary, sessions: readonly SessionSummary[]) {
  if (!canTrack(s)) return;
  if (s.task || s.taskRevision !== undefined) return s.task;
  return sessions.find((p) => taskRepo(p) === taskRepo(s) && canTrack(p) && p.task)?.task;
}

export const taskRevision = (s: SessionSummary, task?: SessionTask) => task?.revision ?? s.taskRevision ?? 0;

export function taskEditorState(
  draft: Pick<SessionTask, 'revision' | 'title' | 'criteria'>,
  revision: number,
  busy: boolean,
) {
  const stale = draft.revision !== revision;
  const valid = !!draft.title.trim() && draft.criteria.every((c) => c.text.trim());
  return { locked: busy, canSave: !busy && !stale && valid, showStale: stale && !busy };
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
  const to = parents.findLast((s) => s.handoffFromId);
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
 * One task row per repository. Only fold predecessors in the current handoff chain. Independent
 * chats (including earlier task owners), active work, requests and archived chats stay accessible.
 */
export function taskRows(sessions: SessionSummary[], selected: string | null, requests: readonly string[]) {
  const repos = new Map<string, SessionTask>();
  const fallback = new Map<string, SessionSummary>();
  for (const s of sessions) {
    if (!canTrack(s)) continue;
    const repo = taskRepo(s);
    // A task can outlive every linked chat. Prefer a visible parent without linking it.
    const parent = fallback.get(repo);
    if (!parent || (parent.archived && !s.archived)) fallback.set(repo, s);
    if (s.task && s.task.revision > (repos.get(repo)?.revision ?? 0)) repos.set(repo, s.task);
  }
  if (!repos.size) return { rows: sessions, selected };
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const tree = buildTree(sessions);
  const keepVisible = new Set(requests);
  if (selected) keepVisible.add(selected);
  const tasks = new Map<string, SessionTask>();
  const hidden = new Set<string>();
  for (const [repo, task] of repos) {
    const current = taskParents(task, byId).current ?? fallback.get(repo);
    if (!current || taskRepo(current) !== repo) continue;
    tasks.set(current.id, task);
    const linked = new Set(task.sessionIds);
    linked.delete(current.id);
    let from = current.handoffFromId;
    while (from && linked.delete(from)) {
      const p = byId.get(from);
      if (!p || taskRepo(p) !== repo) break;
      from = p.handoffFromId;
      if (p.archived) continue;
      const branch = [p, ...below(tree, p.id)];
      if (branch.some((s) => isLive(s) || s.state === 'login-needed' || keepVisible.has(s.id))) continue;
      for (const s of branch) hidden.add(s.id);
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
