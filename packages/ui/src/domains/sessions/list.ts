import {
  formatTool,
  modelLabel,
  type PermissionRequest,
  PROVIDERS,
  type ProviderId,
  type SessionSummary,
} from '@aieditor/shared';
import { isLive } from './archive.ts';
import { isQuestionRequest } from './logic.ts';

/** "Opus 5.5 · high"; an unknown model reads "Claude Code · default". Effort is shown only when known. */
export function agentParts(
  s: { provider: ProviderId; model?: string | undefined; effort?: string | undefined },
  models?: Parameters<typeof modelLabel>[1],
): { model: string; effort?: string } {
  const model = s.model ? modelLabel(s.model, models) : `${PROVIDERS[s.provider].label} · default`;
  return s.effort ? { model, effort: s.effort } : { model };
}

export function agentLabel(
  s: { provider: ProviderId; model?: string | undefined; effort?: string | undefined },
  models?: Parameters<typeof modelLabel>[1],
): string {
  const { model, effort } = agentParts(s, models);
  return effort ? `${model} · ${effort}` : model;
}

/** Compact age: now, 5m, 3h, yesterday, 4d. */
export function formatAgo(iso: string, nowMs: number): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const sec = Math.max(0, Math.round((nowMs - t) / 1000));
  if (sec < 45) return 'now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d}d`;
}

export interface Tree {
  roots: SessionSummary[];
  kids: Map<string, SessionSummary[]>;
}

/** Roots (no parent, or a parent that is not in `list`) and each session's children, oldest first. */
export function buildTree(list: SessionSummary[]): Tree {
  const ids = new Set(list.map((s) => s.id));
  const kids = new Map<string, SessionSummary[]>();
  const roots: SessionSummary[] = [];
  for (const s of [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (s.parentId && ids.has(s.parentId)) kids.set(s.parentId, [...(kids.get(s.parentId) ?? []), s]);
    else roots.push(s);
  }
  return { roots, kids };
}

/** All non-archived sessions below `id` in a built tree. */
export function below(tree: Tree, id: string): SessionSummary[] {
  const out: SessionSummary[] = [];
  for (const c of tree.kids.get(id) ?? []) {
    if (c.archived) continue;
    out.push(c, ...below(tree, c.id));
  }
  return out;
}

/** "2/4": of the sub-sessions below `id` (archived ones not counted), how many are active. */
/**
 * What a child is. A sub-session is a full session of its own (started through the hub: its own agent,
 * chat and mode, it can be opened and messaged). A sub-agent runs inside its parent's CLI (Claude's
 * Agent tool, Codex's sub-agents) and only shows what it did.
 */
export type ChildKind = 'session' | 'agent';
export const childKind = (s: SessionSummary): ChildKind => (s.origin === 'subagent' ? 'agent' : 'session');

/** "1 sub-session, 2 sub-agents": only the kinds present, in that order. */
export function kindsText(list: SessionSummary[]): string {
  const n = { session: 0, agent: 0 };
  for (const c of list) n[childKind(c)] += 1;
  return (['session', 'agent'] as const)
    .filter((k) => n[k] > 0)
    .map((k) => `${n[k]} sub-${k}${n[k] === 1 ? '' : 's'}`)
    .join(', ');
}

export function subCounts(tree: Tree, id: string, perms: ReadonlySet<string> = new Set()) {
  const all = below(tree, id);
  const live = all.filter(isLive);
  const stopping = live.filter((c) => c.statusLine === 'stopping');
  const remaining = live.filter((c) => c.statusLine !== 'stopping');
  const waiting = remaining.filter((c) => c.state === 'waiting' || perms.has(c.id)).length;
  const login = all.filter((c) => c.statusLine !== 'stopping' && c.state === 'login-needed').length;
  return {
    total: all.length,
    active: live.length,
    waiting: waiting + login,
    stopping: stopping.length,
    working: remaining.length - waiting,
    needs: waiting + login > 0 || all.some((c) => c.statusLine !== 'stopping' && perms.has(c.id)),
    kinds: kindsText(all),
    activeKinds: kindsText(remaining),
    stoppingKinds: kindsText(stopping),
  };
}

/**
 * Does a sidebar row carry the counter? With sub-sessions below it, always. Without them only a sub-session does,
 * while its sub-agents work or need the user; a main session with nothing but sub-agents has none.
 */
export const showsCounter = (
  s: Pick<SessionSummary, 'parentId'>,
  c: Pick<ReturnType<typeof subCounts>, 'active' | 'needs'>,
  hasSubSessions: boolean,
): boolean => hasSubSessions || (!!s.parentId && (c.active > 0 || c.needs));

/**
 * A parent whose own turn is over (idle/done) while children still run is not "Done": Claude's background
 * sub-agents outlive the parent's turn. Returns what its row says, or null when the parent speaks for itself.
 */
export function parentActivity(
  own: Pick<SessionSummary, 'state' | 'archived' | 'task'>,
  c: ReturnType<typeof subCounts>,
): { text: string; tone: 'run' | 'need' } | null {
  if (
    own.archived ||
    (c.active === 0 && c.waiting === 0) ||
    (own.task && own.state === 'paused') ||
    own.state === 'error' ||
    own.state === 'login-needed' ||
    isLive(own)
  )
    return null;
  if (c.waiting > 0) return { text: `${c.waiting} needs you`, tone: 'need' };
  return c.working > 0
    ? { text: `${c.activeKinds} working`, tone: 'run' }
    : { text: `${c.stoppingKinds} stopping`, tone: 'run' };
}

/** A status line as a person reads it: `Bash(cd /x && npm test)` becomes `npm test`. */
export function cleanLine(line: string): string {
  return /^[A-Za-z_][\w-]*\(/.test(line.trim()) ? formatTool('other', line).text : line;
}

/** "8s", "3m", "1h": how long a running command has been going. */
export function elapsedShort(iso: string, nowMs: number): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, Math.floor((nowMs - t) / 1000));
  if (s < 60) return `${s}s`;
  return s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`;
}

export const countTitle = (active: number, total: number, kinds?: string) =>
  `${active} of ${total} active${kinds ? ` · ${kinds}` : ''}`;

/** Local HH:MM for a top-level session with an armed limit-reset resume. */
export function autoResumeText(s: SessionSummary): string | null {
  if (s.parentId || s.archived || s.state !== 'paused' || !s.usagePause || !s.autoResumeAt) return null;
  const at = new Date(s.autoResumeAt);
  if (Number.isNaN(at.getTime())) return null;
  const hh = String(at.getHours()).padStart(2, '0');
  const mm = String(at.getMinutes()).padStart(2, '0');
  return `Resumes at ${hh}:${mm}`;
}

/** Does the session, or what it ran lately, match the (lower-cased) filter text? */
export function matchesFilter(s: SessionSummary, q: string): boolean {
  if (!q) return true;
  const hay = [
    s.title,
    s.task?.title ?? '',
    s.statusLine ?? '',
    agentLabel(s),
    ...(s.recent ?? []).map((r) => r.title),
  ];
  return hay.some((h) => h.toLowerCase().includes(q));
}

/** Does this session, or anything below it, match the (lower-cased) filter text? */
export function keeps(t: Tree, s: SessionSummary, q: string): boolean {
  return matchesFilter(s, q) || below(t, s.id).some((d) => matchesFilter(d, q));
}

/** A row's tone: needs you, running, failed, or quiet (''). */
export type Tone = 'run' | 'need' | 'bad' | '';

export function showRowStatus(foldedTask: boolean, state: SessionSummary['state'], tone: Tone) {
  return !foldedTask || state === 'paused' || tone === 'bad' || tone === 'need';
}

export function toneOf(s: Pick<SessionSummary, 'state'>, waiting: boolean): Tone {
  if (waiting || s.state === 'waiting' || s.state === 'login-needed') return 'need';
  if (s.state === 'running' || s.state === 'starting') return 'run';
  if (s.state === 'error') return 'bad';
  return '';
}

/** The row's one state lamp (D58): every row has one, and it is the only coloured mark of its state. */
export type Lamp = 'run' | 'need' | 'bad' | 'done' | 'idle';
export function lampOf(tone: Tone, archived: boolean): Lamp {
  return tone || (archived ? 'done' : 'idle');
}

/** The muted status line under a name. Mode and "sub-agent" are not repeated here: the composer and the nesting say it. */
export function statusText(
  s: SessionSummary,
  waiting: boolean,
  parent?: SessionSummary,
): { text: string; cls: string } {
  if (s.archived) return { text: 'Archived', cls: '' };
  if (s.state === 'login-needed') return { text: 'Login needed', cls: 'need' };
  if (s.state === 'paused') {
    const at = s.usagePause?.resetsAt ? new Date(s.usagePause.resetsAt) : undefined;
    const until = at?.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    return { text: until ? `Paused · usage limit until ${until}` : 'Paused · usage limit', cls: 'need' };
  }
  if (s.statusLine === 'stopping') return { text: 'Stopping…', cls: '' };
  // "worktree": a child working in its own checkout, not its parent's.
  const ownWt = parent !== undefined && s.worktreePath !== parent.worktreePath;
  if (waiting) return { text: ownWt ? 'needs you · worktree' : 'needs you', cls: 'need' };
  if (s.state === 'error') return { text: s.statusLine ?? 'stopped', cls: 'bad' };
  const line = s.statusLine && s.statusLine !== 'own sub-agent' ? cleanLine(s.statusLine) : undefined;
  const text = line ?? (s.state === 'idle' ? 'Idle' : s.state === 'done' ? 'Done' : s.state);
  return { text, cls: s.state === 'waiting' ? 'need' : '' };
}

/**
 * Sessions that share a title (two "Permission kinds", a handoff) get a short tag made of what differs
 * among them: the agent, then the worktree, and "#2", "#3" (start order) where that still collides.
 */
export function sameTitleTags(sessions: SessionSummary[]): Map<string, string> {
  const out = new Map<string, string>();
  const groups = new Map<string, SessionSummary[]>();
  for (const s of sessions) {
    const k = s.title.trim().toLowerCase();
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  const agent = (s: SessionSummary) => PROVIDERS[s.provider].label;
  const wt = (s: SessionSummary) => s.worktreePath.split(/[\\/]/).pop() ?? '';
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const parts = [agent, wt].filter((f) => new Set(g.map(f)).size > 1);
    const base = new Map(g.map((s) => [s.id, parts.map((f) => f(s)).join(' · ')]));
    const seen = new Map<string, number>();
    for (const s of g) {
      const b = base.get(s.id) ?? '';
      const n = (seen.get(b) ?? 0) + 1;
      seen.set(b, n);
      const tag = n > 1 ? [b, `#${n}`].filter(Boolean).join(' ') : b;
      if (tag) out.set(s.id, tag);
    }
  }
  return out;
}

/** "3 files changed". No line counts here: a session's own edits add up to more than the diff they leave. */
export function filesChangedText(files: number | undefined): string {
  return files ? `${files} file${files === 1 ? '' : 's'} changed` : 'No files changed';
}

export function permissionLine(request: PermissionRequest, selected: boolean): string {
  if (selected) return 'Waiting for your approval';
  if (isQuestionRequest(request)) return `Asks: ${request.questions?.[0]?.question ?? request.title}`;
  const { command, url, paths } = request.detail;
  if (command) return `Wants to run ${command}`;
  if (request.kind === 'network' && url) return `Wants to open ${url}`;
  if (request.kind === 'edit' && paths?.[0]) return `Wants to edit ${paths[0]}`;
  if (request.kind === 'outside-repo' && paths?.[0]) return `Wants to use ${paths[0]}, outside the project`;
  return request.title;
}
