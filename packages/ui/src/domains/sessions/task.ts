import {
  type GitTaskResult,
  PERSONAL_BOARD,
  PROVIDERS,
  type RepoTaskSnapshot,
  type SessionSummary,
  type SessionTask,
} from '@aieditor/shared';
import { samePath } from '../../state/checkout.ts';

export type Offer = NonNullable<SessionSummary['taskOffer']>;
// A chat can unmount while the user is editing an inline suggestion or reconciling a conflict.
// Keep those edits in memory until the user saves or dismisses them.
type Draft = Pick<SessionTask, 'revision' | 'title' | 'criteria' | 'completed'>;
export type OfferDraft = { offer: Offer; draft: Draft; history: Draft[] };
const drafts = new Map<string, OfferDraft>();
const listeners = new Set<() => void>();
export const offerDrafts = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  get: (sessionId: string) => drafts.get(sessionId),
  save(sessionId: string, value: OfferDraft) {
    drafts.set(sessionId, value);
    for (const listener of listeners) listener();
  },
  // A save that outlives the original form must not clear edits made after returning to the chat.
  clear(sessionId: string, expected: OfferDraft | undefined) {
    if (drafts.get(sessionId) !== expected || !drafts.delete(sessionId)) return;
    for (const listener of listeners) listener();
  },
};

export function proposedTask({ title, criteria, revision, taskId }: Omit<Offer, 'id'>, task?: SessionTask) {
  return {
    title,
    taskId: taskId ?? task?.id,
    revision,
    completed: false,
    criteria: [...(task?.criteria ?? []), ...criteria.map((text) => ({ text, met: false, evidence: '' }))],
  };
}

export const canTrack = (s: SessionSummary) => !s.parentId && s.origin === 'user';
export const taskRepo = (s: SessionSummary) => s.taskRepoId ?? s.repoId;

/** A repository task is visible even from a parent that hasn't contributed to it yet. */
export function taskFor(s: SessionSummary, sessions: readonly SessionSummary[]) {
  if (!canTrack(s)) return;
  if (s.task || s.taskRevision !== undefined) return s.task;
  // Only legacy snapshots without stable identities used a repository-wide projection.
  const peers = sessions.filter((p) => taskRepo(p) === taskRepo(s) && canTrack(p) && p.task);
  if (!peers.some((p) => p.task?.id)) return peers[0]?.task;
}

export const taskRevision = (s: SessionSummary, task?: SessionTask) => task?.revision ?? s.taskRevision ?? 0;

// A new, unbound draft has no saved card to overwrite. Other board edits can advance its base.
export function currentDraft<T extends { revision: number }>(draft: T, revision: number, creating: boolean) {
  return creating && draft.revision !== revision ? { ...draft, revision } : draft;
}

export function taskEditorState(
  draft: Pick<SessionTask, 'revision' | 'title' | 'criteria'>,
  revision: number,
  busy: boolean,
) {
  const stale = draft.revision !== revision;
  const valid =
    !!draft.title.trim() && draft.criteria.length > 0 && draft.criteria.every((c) => c.text.trim());
  return { locked: busy, canSave: !busy && !stale && valid, showStale: stale && !busy };
}

export type TaskConfirmation = { action: 'remove' | 'finish'; snapshot: SessionTask };

export function taskConfirmationAction(confirm: TaskConfirmation, current?: SessionTask) {
  return confirm.snapshot.id === current?.id && confirm.snapshot.revision === current?.revision
    ? confirm.action
    : 'review';
}

export type Criterion = SessionTask['criteria'][number];

// A removed menu or row leaves focus on the document. Never displace a new keyboard target.
export function restoreTaskFocus(
  target: Pick<HTMLElement, 'isConnected' | 'focus'> | null | undefined,
  idle = !document.activeElement || document.activeElement === document.body,
) {
  if (idle && target?.isConnected) target.focus();
}

export type CriterionFocus = { revision: number; index: number; text: string; met: boolean };

export function criterionFocus(
  before: SessionTask,
  index: number,
  saved: SessionTask | undefined,
): CriterionFocus | undefined {
  const row = before.criteria[index];
  const next = saved?.criteria[index];
  if (
    !row ||
    !saved ||
    saved.id !== before.id ||
    saved.revision <= before.revision ||
    (!before.id && saved.revision !== before.revision + 1) ||
    next?.text !== row.text ||
    next.met === row.met
  )
    return;
  return { revision: saved.revision, index, text: row.text, met: next.met };
}

export function taskStatus(task: Pick<SessionTask, 'criteria' | 'completed'>) {
  const criteria = task.criteria.map((criterion, index) => ({ criterion, index }));
  const open = criteria.filter(({ criterion }) => !criterion.met);
  const verified = criteria.filter(({ criterion }) => criterion.met);
  const count = verified.length;
  const total = criteria.length;
  const progress = total ? `${count} of ${total} verified` : 'No criteria';
  const ready = total > 0 && open.length === 0;
  return {
    open,
    verified,
    next: open[0]?.criterion,
    count,
    total,
    progress,
    ready,
    label: task.completed ? 'Completed' : ready ? 'Ready to finish' : 'Task',
  };
}

export function taskRowText(task: SessionTask) {
  const { label, progress } = taskStatus(task);
  return `${label} · ${progress}`;
}

// The stored criterion is the entire prompt. Evidence, other criteria and chat history are separate.
export async function copyPrompt(
  criterion: Pick<Criterion, 'text'>,
  clipboard: Pick<Clipboard, 'writeText'> | undefined,
) {
  if (!clipboard) throw new Error('Clipboard unavailable. Select the criterion text to copy it.');
  try {
    await clipboard.writeText(criterion.text);
  } catch {
    throw new Error('Could not copy prompt. Check clipboard access or select the criterion text.');
  }
}

export function verificationDraft(draft: string, text: string) {
  const ask = `Please verify this task criterion and record the result as evidence.\n\n${text}`;
  if (draft.endsWith(ask)) return draft;
  return draft ? `${draft}\n\n${ask}` : ask;
}

// Both streams advance independently. A pending send can outlive a new transcript item.
export function taskUpdateKey(items: readonly { id: string }[], pending: readonly { id: string }[]) {
  return JSON.stringify([items.at(-1)?.id, pending.at(-1)?.id]);
}

export function taskMilestone(before: SessionTask | undefined, task: SessionTask) {
  if (!before || before.id !== task.id || task.revision <= before.revision) return;
  if (task.completed) {
    if (!before.completed)
      return { label: 'Task completed', detail: 'Chats and evidence are still available.' };
    return;
  }
  if (before.completed) return { label: 'Task reopened', detail: task.title };
  // The indexes identify the same criteria only if the existing rows still match.
  if (!before.criteria.every((c, i) => task.criteria[i]?.text === c.text)) return;
  const added = task.criteria.slice(before.criteria.length);
  if (added.length) return { label: 'Added to task', detail: added.map((c) => c.text).join(' · ') };
  // Swapping two same-text rows can look like verification at one index.
  const counts = new Map<string, number>();
  for (const { text } of task.criteria) counts.set(text, (counts.get(text) ?? 0) + 1);
  const verified = task.criteria.filter(
    (c, i) => c.met && !before.criteria[i]?.met && counts.get(c.text) === 1,
  );
  if (verified.length) return { label: 'Verified', detail: verified.map((c) => c.text).join(' · ') };
}

type TaskUpdate = {
  task: SessionTask | undefined;
  key: string;
  notice?: ReturnType<typeof taskMilestone>;
};

/** A new item retires the previous notice. A revision in the same commit belongs to the new item. */
export function taskUpdate(
  previous: TaskUpdate | undefined,
  task: SessionTask | undefined,
  key: string,
): TaskUpdate {
  if (
    previous &&
    previous.task?.id === task?.id &&
    previous.task?.revision === task?.revision &&
    previous.key === key
  )
    return previous;
  return { task, key, notice: task && taskMilestone(previous?.task, task) };
}

export function taskParents(task: SessionTask, byId: ReadonlyMap<string, SessionSummary>) {
  const parents = task.sessionIds.flatMap((id) => byId.get(id) ?? []);
  const current =
    parents.findLast((s) => !s.archived && (!task.id || s.task?.id === task.id)) ??
    (task.id ? undefined : parents.at(-1));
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

/** Keep every actual chat in the list. Only the pin target carries task metadata for search and rendering. */
export function taskRows(sessions: SessionSummary[]): SessionSummary[] {
  if (sessions.some((s) => s.task?.id)) {
    const byId = new Map(sessions.map((s) => [s.id, s]));
    return sessions.map((s) => {
      if (!s.task || taskParents(s.task, byId).current?.id === s.id) return s;
      const { task: _, ...row } = s;
      return row;
    });
  }
  const repos = new Map<string, SessionTask>();
  const revisions = new Map<string, number>();
  const fallback = new Map<string, SessionSummary>();
  for (const s of sessions) {
    if (!canTrack(s)) continue;
    const repo = taskRepo(s);
    // A task can outlive every linked chat. Prefer a visible parent without linking it.
    const parent = fallback.get(repo);
    if (!parent && !s.archived) fallback.set(repo, s);
    const revision = taskRevision(s, s.task);
    if (revision > (revisions.get(repo) ?? 0)) {
      revisions.set(repo, revision);
      if (s.task) repos.set(repo, s.task);
      else repos.delete(repo);
    }
  }
  if (!revisions.size) return sessions;
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const tasks = new Map<string, SessionTask>();
  for (const [repo, task] of repos) {
    const current = taskParents(task, byId).current;
    const visible = fallback.get(repo);
    const target = current && !current.archived ? current : visible;
    if (target && taskRepo(target) === repo) tasks.set(target.id, task);
  }
  return sessions.map((s) => {
    const task = tasks.get(s.id);
    if (task === s.task) return s;
    const { task: _stored, ...chat } = s;
    return task ? { ...chat, task } : chat;
  });
}

/** A pin's React key. Not its revision: an edit would redraw it and lose the ring's last step. */
export const taskPinKey = (repoId: string, task: SessionTask): string => `${repoId}:${task.id ?? task.title}`;

/** Pin to one active checkout when possible, otherwise keep the repository visible by itself. */
export function taskPins(rows: SessionSummary[], active: RepoTaskSnapshot['active']) {
  const byId = new Map(rows.filter((s) => !s.archived && canTrack(s)).map((s) => [s.id, s]));
  const pins = new Map<string, Array<{ repoId: string; task: SessionTask; chatId?: string }>>();
  for (const { repoId, task } of active) {
    if (repoId === PERSONAL_BOARD) continue;
    const target = taskParents(task, byId).current;
    const chat = target && taskRepo(target) === repoId ? target : undefined;
    const key = chat?.repoId ?? repoId;
    const list = pins.get(key) ?? [];
    list.push({ repoId, task, chatId: chat?.id });
    pins.set(key, list);
  }
  return pins;
}
