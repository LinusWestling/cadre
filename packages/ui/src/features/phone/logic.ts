import type {
  ChatItem,
  PermissionRequest,
  ProviderUsage,
  RepoTaskSnapshot,
  SessionState,
  SessionSummary,
  SpawnRequest,
  ToolCall,
} from '@aieditor/shared';
import type { ApiClient, ConnState } from '../../api/client.ts';
import { groupArchived, isLive } from '../../domains/sessions/archive.ts';
import { anchorPermissions, isSubagent } from '../../domains/sessions/lanes.ts';
import { agentLabel, below, buildTree, statusText, subCounts } from '../../domains/sessions/list.ts';
import { stateDot } from '../../domains/sessions/logic.ts';
import { canTrack, taskParents, taskRepo } from '../../domains/sessions/task.ts';
import { highestWindow } from '../../domains/usage/logic.ts';
import { meterTone } from '../../domains/usage/statusbar.ts';

/** Pure phone-only presentation rules. Shared ones live in domains/<domain>/logic.ts. */

/** The domain's stateDot; the phone shows a stopped session as idle (the desktop shows it as done). */
export const phoneStateDot = (s: SessionState, waiting: boolean): string =>
  s === 'stopped' && !waiting ? 'idle' : stateDot(s, waiting);

/** The last two segments of a path ("app/src"), split on both separators (Windows, D19). */
export const shortPath = (p: string): string => p.split(/[\\/]/).filter(Boolean).slice(-2).join('/');

/* ---------------- sessions page ---------------- */

/** Repository tasks survive every chat. Only open a linked chat if it is still active. */
export function homeTasks(
  repoId: string | undefined,
  sessions: SessionSummary[],
  active: RepoTaskSnapshot['active'],
  archived: RepoTaskSnapshot['archived'],
) {
  const root = sessions.find((s) => s.repoId === repoId && s.taskRepoId)?.taskRepoId ?? repoId;
  const visible = (entry: { repoId: string }) => !root || entry.repoId === root;
  const parents = new Map(sessions.filter((s) => canTrack(s) && !s.archived).map((s) => [s.id, s]));
  return {
    active: active.filter(visible).map((entry) => {
      const { current } = taskParents(entry.task, parents);
      return { ...entry, chatId: current && taskRepo(current) === entry.repoId ? current.id : undefined };
    }),
    archived: archived.filter(visible),
  };
}

export interface HomeRow {
  s: SessionSummary;
  /** Agents below it (sub-agents and sub-sessions) that are not put away. */
  agents: { active: number; total: number; waiting: number /** On a plan limit. */; paused: number };
}

export interface HomeSections {
  /** Requests to answer on the spot, each with the session whose chat it belongs to. */
  asks: { req: PermissionRequest; session: string }[];
  /** Sessions that wait for the user without a request that can be answered here. */
  needs: HomeRow[];
  working: HomeRow[];
  finished: HomeRow[];
  archived: SessionSummary[];
}

/**
 * The sessions page: what needs the user, what works, what is finished; newest first. Sessions another one
 * started are not listed: their parent's row counts them and its chat shows them. A session whose own request
 * is shown as a card has no row of its own.
 */
export function homeSections(
  sessions: SessionSummary[],
  perms: PermissionRequest[],
  asking: readonly SpawnRequest[],
): HomeSections {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const asks = anchorPermissions(perms, byId).flatMap((p, i) =>
    byId.has(p.sessionId) ? [{ req: perms[i] as PermissionRequest, session: p.sessionId }] : [],
  );
  const carded = new Set([...asks.map((a) => a.session), ...asking.map((r) => r.parentSessionId)]);
  const waits = new Set(perms.map((p) => p.sessionId));
  const { active, archived } = groupArchived(sessions);
  const tree = buildTree(active);
  const out: HomeSections = {
    asks,
    needs: [],
    working: [],
    finished: [],
    archived: buildTree(archived).roots.filter((s) => !isSubagent(s)),
  };
  for (const s of tree.roots) {
    const kids = below(tree, s.id);
    const c = subCounts(tree, s.id, waits);
    const paused = kids.filter((k) => k.state === 'paused').length;
    const row: HomeRow = { s, agents: { active: c.active, total: c.total, waiting: c.waiting, paused } };
    // An agent paused on a plan limit goes on later: what it was asked for is not finished.
    const unfinished = paused > 0 || c.waiting > 0 || kids.some(isLive);
    // A request of its own sub-agent is the session's too, but the session itself still works.
    const own = carded.has(s.id);
    if (own && !unfinished) continue;
    if (!own && (s.state === 'waiting' || s.state === 'login-needed')) out.needs.push(row);
    else if (isLive(s) || s.state === 'paused' || unfinished) out.working.push(row);
    else out.finished.push(row);
  }
  for (const list of [out.needs, out.working, out.finished])
    list.sort((a, b) => b.s.updatedAt.localeCompare(a.s.updatedAt));
  out.archived.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return out;
}

/** The line under a session's name; a quiet session says which agent it is instead of "Idle". */
export function rowLine(s: SessionSummary): { text: string; cls: string } {
  const st = statusText(s, false);
  return /^(idle|your turn|done|archived|unarchived)$/i.test(st.text)
    ? { text: agentLabel(s), cls: '' }
    : { ...st, text: stateWords(st.text) };
}

/** The computer's own state words as a sentence; anything else (a command, a path) is left as it is. */
export const stateWords = (text: string): string =>
  text === 'unarchived'
    ? 'Your turn'
    : /^(your turn|needs you|app closed|working|running|stopped)\b/.test(text)
      ? text[0]!.toUpperCase() + text.slice(1)
      : text;

/** "2 of 3 agents working", "1 of 3 agents needs you"; empty when all of them are finished. */
export function agentsText({ active, total, waiting, paused }: HomeRow['agents']): string {
  const noun = `agent${total === 1 ? '' : 's'}`;
  if (active === 0) {
    if (waiting > 0) return `${waiting} of ${total} ${noun} need${waiting === 1 ? 's' : ''} you`;
    return paused ? `${paused} of ${total} ${noun} paused` : '';
  }
  return waiting > 0
    ? `${waiting} of ${total} ${noun} need${waiting === 1 ? 's' : ''} you`
    : `${active} of ${total} ${noun} working`;
}

/* ---------------- the chats page's header ---------------- */

/**
 * The chats the page shows: one project's, or every project's while none is picked. The page starts with all
 * of them, so a chat of another project is never hidden behind the project the computer has open.
 */
export const sessionsInScope = (
  list: readonly SessionSummary[],
  repoId: string | undefined,
): SessionSummary[] => (repoId ? list.filter((s) => s.repoId === repoId) : [...list]);

/** What the selector on the left of the header says: "All" until a project is picked. */
export const scopeName = (name: string | undefined): string => name ?? 'All';

/**
 * The account menu, in order: what the account icon opens on both the chats page and Plan. There is no second
 * "more" menu; Settings opens on its Account tab.
 */
export const ACCOUNT_MENU = [
  { id: 'usage', icon: 'gauge', title: 'Usage' },
  { id: 'appearance', icon: 'sun', title: 'Appearance' },
  { id: 'settings', icon: 'gear', title: 'Settings' },
] as const;
export type AccountEntry = (typeof ACCOUNT_MENU)[number]['id'];

/** The Settings page's switch: the two panes it shows. */
export const SETTINGS_TABS = [
  { id: 'account', title: 'Account' },
  { id: 'appearance', title: 'Appearance' },
] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number]['id'];

/** The fullest window of every plan (the one that stops you first), as the account menu's Usage row shows it. */
export function usageHeadline(
  usage: readonly ProviderUsage[],
  warnPct: number,
): { pct: number | null; label: string; tone: string } {
  const top = usage
    .filter((u) => u.available)
    .flatMap((u) => highestWindow(u) ?? [])
    .sort((a, b) => (b.usedPct ?? 0) - (a.usedPct ?? 0))[0];
  const pct = top?.usedPct ?? null;
  return {
    pct: pct === null ? null : Math.round(Math.min(100, pct)),
    label: top?.label ?? '',
    tone: meterTone(pct, warnPct),
  };
}

/* ---------------- requests ---------------- */

/** A request as a question the two buttons answer. */
export function askTitle(p: Pick<PermissionRequest, 'kind' | 'detail'>): string {
  if (p.detail.tool === 'switch_mode') return 'Start working on this plan?';
  switch (p.kind) {
    case 'shell':
      return 'Run this command?';
    case 'network':
      return 'Use the network?';
    case 'outside-repo':
      return 'Work outside the repository?';
    case 'edit':
      return (p.detail.paths?.length ?? 1) > 1 ? 'Change these files?' : 'Change this file?';
    case 'mcp':
      return 'Use this tool?';
    case 'spawn':
      return 'Start a new session?';
    default:
      return 'Allow this?';
  }
}

/**
 * What a request is about, each thing said once: the agent's own words (or the question they answer) and the
 * command, address or files in full unless those words already name them.
 */
export function askParts(p: Pick<PermissionRequest, 'kind' | 'detail' | 'title'>): {
  why: string;
  what: string;
} {
  const what = p.detail.command ?? p.detail.url ?? p.detail.paths?.join('\n') ?? '';
  if (!p.title || p.title === what) return { why: '', what };
  return { why: p.title, what: what && !p.detail.command && p.title.includes(what) ? '' : what };
}

/* ---------------- chat ---------------- */

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Finished tool calls in a sentence: "Read 4 files, ran 2 commands". */
export function stepsText(calls: readonly ToolCall[]): string {
  const n = (...kinds: ToolCall['kind'][]) => calls.filter((c) => kinds.includes(c.kind)).length;
  const read = n('read');
  const edited = n('edit', 'delete', 'move');
  const ran = n('execute');
  const searched = n('search');
  const fetched = n('fetch');
  const agents = n('agent');
  const other = calls.length - read - edited - ran - searched - fetched - agents;
  const text = [
    read && `read ${count(read, 'file')}`,
    searched && (searched === 1 ? 'searched once' : `searched ${searched} times`),
    edited && `made ${count(edited, 'edit')}`,
    ran && `ran ${count(ran, 'command')}`,
    fetched && `opened ${count(fetched, 'page')}`,
    agents && `started ${count(agents, 'agent')}`,
    other && `used ${count(other, 'other tool')}`,
  ]
    .filter(Boolean)
    .join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** When the running turn began (epoch ms): the last message the agent received. */
export function turnStartedAt(items: readonly ChatItem[]): number | undefined {
  const u = items.findLast(
    (it) => it.kind === 'user' && (it.delivery === undefined || it.delivery === 'sent'),
  );
  const t = u?.kind === 'user' ? Date.parse(u.sentAt ?? u.at) : Number.NaN;
  return Number.isNaN(t) ? undefined : t;
}

/** "Finished: smallest, but no smooth curves": the first line of an agent's last reply, without Markdown marks. */
export function lastWords(items: readonly ChatItem[]): string {
  const it = items.findLast((x) => x.kind === 'agent' && !x.shortened && x.text.trim() !== '');
  const line =
    it?.kind === 'agent'
      ? (it.text
          .split('\n')
          .map((l) => l.replace(/^[#>\-*\s]+/, '').trim())
          .find(Boolean) ?? '')
      : '';
  return line.replace(/[*_`]/g, '');
}

/* ---------------- pages ---------------- */

/** The pages behind the browser's history entries; `at` is the open one. Those after it are for "forward". */
export interface PageStack<T> {
  all: T[];
  at: number;
}

/** A new page, or one in the open page's place: the browser drops what came after a new entry. */
export const openPage = <T>({ all, at }: PageStack<T>, page: T, replace = false): PageStack<T> =>
  replace
    ? { all: all.map((p, i) => (i === at ? page : p)), at }
    : { all: [...all.slice(0, at + 1), page], at: at + 1 };

/** The browser went to entry `depth` (0 = the sessions page); one from before a reload is not known here. */
export const goToPage = <T>(s: PageStack<T>, depth: number): PageStack<T> => ({
  ...s,
  at: Math.max(0, Math.min(depth, s.all.length - 1)),
});

/* ---------------- window ---------------- */

/** Preserve follow mode when layout grows and an earlier scroll event arrives at the same offset. */
export function followsTranscriptEnd(
  {
    scrollHeight,
    clientHeight,
    scrollTop,
  }: { scrollHeight: number; clientHeight: number; scrollTop: number },
  previousTop = scrollTop + 1,
  following = false,
): boolean {
  const nearEnd = scrollHeight - clientHeight - scrollTop <= 24;
  return nearEnd || (following && scrollTop >= previousTop);
}

/** Compare to the unfocused height too: Android can resize both viewports for the keyboard. */
export function keyboardOccludesPhone(
  layoutHeight: number,
  visibleHeight: number,
  scale: number,
  editing: boolean,
  restingHeight: number,
): boolean {
  return editing && Math.abs(scale - 1) < 0.01 && Math.max(layoutHeight, restingHeight) - visibleHeight > 120;
}

/** "Offline" is shown only after this long, so a quick reconnect doesn't flash it. */
export const OFFLINE_GRACE_MS = 2500;

/**
 * Tell `set` whether the connection is gone for longer than the grace. Retries flip between connecting and offline
 * and do not restart it. While the app is not on screen it has no connection on purpose: the grace starts on return,
 * also when the phone was offline before.
 */
export function watchSlow(
  api: Pick<ApiClient, 'state' | 'onState'>,
  set: (slow: boolean) => void,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sync = () => {
    if (api.state === 'open' || api.state === 'paused') {
      clearTimeout(timer);
      timer = undefined;
      set(false);
    } else timer ??= setTimeout(() => set(true), OFFLINE_GRACE_MS);
  };
  sync();
  const off = api.onState(sync);
  return () => {
    off();
    clearTimeout(timer);
  };
}

/** What the paired phone shows for the connection: the app (`main`), a page over or instead of it, or both. */
export function phoneGate(c: {
  conn: ConnState;
  closeCode: number | undefined;
  hadToken: boolean;
  paired: boolean;
  /** Connected at least once since launch. */
  seenOpen: boolean;
  /** Not connected for longer than a quick reconnect takes, while on screen. */
  slow: boolean;
}): { main: boolean; page: 'revoked' | 'unknown' | 'offline' | 'connecting' | null } {
  if (c.conn === 'unauthorized') {
    if (c.hadToken && c.closeCode === 4410) return { main: false, page: 'revoked' };
    // Includes 4429: only a token the daemon does not know is ever rate limited.
    if (c.hadToken || !c.paired) return { main: false, page: 'unknown' };
  }
  if (c.conn === 'open') return { main: true, page: null };
  if (c.slow) return { main: c.seenOpen, page: 'offline' };
  return c.seenOpen ? { main: true, page: null } : { main: false, page: 'connecting' };
}
