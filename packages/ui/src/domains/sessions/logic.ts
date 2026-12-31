import {
  type ApprovalMode,
  type ChatItem,
  DEFAULT_APPROVAL_MODE,
  type HubLimit,
  MAX_SESSION_LIMIT,
  type MethodParams,
  type ModeMapping,
  type PermissionRequest,
  PROVIDERS,
  type ProviderId,
  type SessionState,
  type SessionSummary,
  type ToolCall,
} from '@aieditor/shared';
import { bareChatFiles } from './chatFiles.ts';

/** Pure sessions-domain logic shared by the desktop agent tab and the phone. No React, no I/O. */

/** Split message text into ordinary runs and local file references. */
export function chatFileParts(text: string): { text: string; path?: string }[] {
  const parts: { text: string; path?: string }[] = [];
  let end = 0;
  for (const ref of bareChatFiles(text)) {
    if (ref.start > end) parts.push({ text: text.slice(end, ref.start) });
    parts.push({ text: text.slice(ref.start, ref.end), path: ref.path });
    end = ref.end;
  }
  if (end < text.length) parts.push({ text: text.slice(end) });
  return parts;
}

/* ---------------- state ---------------- */

const STATE_DOT: Record<SessionState, string> = {
  starting: 'run',
  running: 'run',
  waiting: 'wait',
  'login-needed': 'wait',
  paused: 'wait',
  idle: 'idle',
  done: 'done',
  error: 'err',
  stopped: 'done',
};

/** The `.dot` tone for a session state; `waiting` (a pending permission) wins over the state. */
export const stateDot = (s: SessionState, waiting = false): string => (waiting ? 'wait' : STATE_DOT[s]);

export const isBusy = (s: SessionState) => s === 'running' || s === 'starting' || s === 'waiting';

/** Tree order: roots by creation, each followed by its children (recursively). */
export function treeOrder(list: SessionSummary[]): Array<{ s: SessionSummary; depth: number }> {
  const ids = new Set(list.map((s) => s.id));
  const kids = new Map<string, SessionSummary[]>();
  const roots: SessionSummary[] = [];
  for (const s of [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (s.parentId && ids.has(s.parentId)) kids.set(s.parentId, [...(kids.get(s.parentId) ?? []), s]);
    else roots.push(s);
  }
  const out: Array<{ s: SessionSummary; depth: number }> = [];
  const walk = (s: SessionSummary, depth: number) => {
    out.push({ s, depth });
    for (const k of kids.get(s.id) ?? []) walk(k, depth + 1);
  };
  for (const r of roots) walk(r, 0);
  return out;
}

/* ---------------- collapsible groups ---------------- */

export interface GroupFold {
  /** Whether the group shows its rows. */
  open: boolean;
  /** The selection the group last opened itself for; null when the selected session is not in it. */
  revealedFor: string | null;
}

/** Every collapsible group's fold by id: repository headings, parent rows, "finished" folds, the Archived group. */
export type GroupFolds = Readonly<Record<string, GroupFold>>;

/** Does group `id` show its rows? A group nobody touched and nothing revealed shows `fallback`. */
export const groupOpen = (folds: GroupFolds, id: string, fallback: boolean): boolean =>
  folds[id]?.open ?? fallback;

/**
 * The folds after the selection changed to `selected`, which sits in the groups `holding`. A group that
 * has not seen this selection opens once, so a session picked from elsewhere (a toast, a deep link) is not
 * hidden; a group that already opened itself for it is left exactly as the user left it, so a click that
 * collapsed it holds. Groups without the selection forget their reveal. Returns the same object when
 * nothing changes, so a re-render or a data refresh never reopens a group. An explicit navigation
 * shortcut can request 'always' to reveal a target that is already selected.
 */
export function groupFoldsOnSelect(
  folds: GroupFolds,
  holding: ReadonlySet<string>,
  selected: string | null,
  reveal: 'once' | 'always' = 'once',
): GroupFolds {
  let out: Record<string, GroupFold> | null = null;
  const put = (id: string, fold: GroupFold) => {
    out ??= { ...folds };
    out[id] = fold;
  };
  for (const [id, f] of Object.entries(folds))
    if (!holding.has(id) && f.revealedFor !== null) put(id, { open: f.open, revealedFor: null });
  if (selected !== null)
    for (const id of holding) {
      const f = folds[id];
      if (f === undefined || f.revealedFor !== selected || (reveal === 'always' && !f.open))
        put(id, { open: true, revealedFor: selected });
    }
  return out ?? folds;
}

/**
 * The folds after a click on the heading of group `id`, which showed `shown` rows: it always flips,
 * whatever is selected. A selected session inside the group is remembered as already revealed, so nothing
 * reopens what the user just closed. Only the rows hide; the open chat stays open.
 */
export function groupFoldsOnToggle(
  folds: GroupFolds,
  id: string,
  shown: boolean,
  holding: ReadonlySet<string>,
  selected: string | null,
): GroupFolds {
  const cur = folds[id];
  return {
    ...folds,
    [id]: {
      open: !shown,
      revealedFor: holding.has(id) && selected !== null ? selected : (cur?.revealedFor ?? null),
    },
  };
}

/* ---------------- approval modes ---------------- */

export interface ModeInfo {
  icon: string;
  label: string;
  desc: string;
  /** Chip text. */
  short: string;
}

export const MODES: Record<ApprovalMode, ModeInfo> = {
  ask: { icon: 'shield', label: 'Ask all', desc: 'Asks before every edit, command and fetch', short: 'Ask' },
  'accept-edits': {
    icon: 'edit',
    label: 'Accept edits',
    desc: 'Edits apply (revertible). Commands, network and anything outside the repo ask',
    short: 'Edits',
  },
  plan: { icon: 'read', label: 'Plan', desc: 'Reads and proposes a plan. Changes nothing', short: 'Plan' },
  yolo: {
    icon: 'bolt',
    label: 'Yolo',
    desc: 'No tool approvals for edits, commands or network access',
    short: 'Yolo',
  },
};
export const MODE_ORDER: ApprovalMode[] = ['ask', 'accept-edits', 'plan', 'yolo'];

/** A draft's explicit pick, else its provider's remembered pick, else Settings; unavailable modes fall through. */
export function resolveDraftMode(
  picked: ApprovalMode | null,
  remembered: ApprovalMode | undefined,
  configured: ApprovalMode,
  modes: ModeMapping[] | undefined,
): ApprovalMode {
  const supported = (m: ApprovalMode | null | undefined): m is ApprovalMode =>
    m !== null && m !== undefined && modes?.find((row) => row.mode === m)?.native !== null;
  return (
    [picked, remembered, configured, DEFAULT_APPROVAL_MODE, 'ask' as const].find(supported) ??
    DEFAULT_APPROVAL_MODE
  );
}

/* ---------------- where a session works ---------------- */

const segments = (p: string) => p.split(/[\\/]/).filter(Boolean);

/**
 * "main checkout" or "wt/<name>" for a session's checkout. Worktrees live under `<repo>.wt/`, so the name is
 * everything after that segment. With `repoPath`, the repository itself is the main checkout and any other
 * path without a `.wt` segment is named by its last segment. Splits on both separators (Windows, D19).
 */
export function worktreeLabel(worktreePath: string, repoPath?: string): string {
  const parts = segments(worktreePath);
  if (!parts.length) return 'main checkout';
  if (repoPath !== undefined && segments(repoPath).join('/') === parts.join('/')) return 'main checkout';
  const i = parts.findIndex((x) => x.endsWith('.wt'));
  if (i >= 0 && i < parts.length - 1) return `wt/${parts.slice(i + 1).join('/')}`;
  return repoPath ? `wt/${parts.at(-1)}` : 'main checkout';
}

/* ---------------- transcript ---------------- */

/** The tool calls of a transcript, in order. */
export const toolCalls = (items: ChatItem[]): ToolCall[] =>
  items.flatMap((it) => (it.kind === 'tool' ? [it.toolCall] : []));

/**
 * A prompt the gate did not deliver (ARCHITECTURE §4.3): the registry records it as a system error
 * right after its user item. Nothing else shows it in native mode, where the terminal is the chat.
 * Other errors since the last prompt show too, without Send again.
 */
export function failedPrompt(items: ChatItem[]): { id: string; text: string; prompt?: string } | null {
  let u = -1;
  for (let i = items.length - 1; i >= 0; i--)
    if (items[i]?.kind === 'user') {
      u = i;
      break;
    }
  const after = items[u + 1];
  if (u >= 0 && after?.kind === 'system' && after.code === 'prompt-not-sent') {
    const user = items[u] as Extract<ChatItem, { kind: 'user' }>;
    return {
      id: after.id,
      text: after.text,
      ...(user.delivery === 'not-sent' || user.images?.length ? {} : { prompt: user.text }),
    };
  }
  for (let i = items.length - 1; i > u; i--) {
    const it = items[i];
    if (it?.kind === 'system' && it.level === 'error') return { id: it.id, text: it.text };
  }
  return null;
}

/* ---------------- tool calls ---------------- */

/** Label and icon per tool kind; unknown kinds read as `other`. */
export const KIND: Record<string, { label: string; icon: string }> = {
  read: { label: 'read', icon: 'read' },
  edit: { label: 'edit', icon: 'edit' },
  delete: { label: 'delete', icon: 'trash' },
  move: { label: 'move', icon: 'swap' },
  search: { label: 'search', icon: 'search' },
  execute: { label: 'shell', icon: 'term' },
  think: { label: 'think', icon: 'spark' },
  fetch: { label: 'fetch', icon: 'globe' },
  hub: { label: 'hub', icon: 'hub' },
  agent: { label: 'agent', icon: 'agent' },
  other: { label: 'tool', icon: 'agent' },
};

export const kindInfo = (kind: string): { label: string; icon: string } =>
  KIND[kind] ?? (KIND.other as { label: string; icon: string });

/**
 * What a tool card shows in its header: kind label and icon, the summed +/− of its changes, and a short status
 * ("needs you", "failed", "cancelled"; empty while it runs or once it completed).
 */
export function toolMeta(t: ToolCall): {
  kind: string;
  label: string;
  icon: string;
  add: number;
  del: number;
  statusText: string;
} {
  const k = kindInfo(t.kind);
  const changes = t.changes ?? [];
  return {
    kind: KIND[t.kind] ? t.kind : 'other',
    label: k.label,
    icon: k.icon,
    add: changes.reduce((n, c) => n + c.additions, 0),
    del: changes.reduce((n, c) => n + c.deletions, 0),
    statusText:
      t.status === 'awaiting-permission'
        ? 'needs you'
        : t.status === 'failed'
          ? 'failed'
          : t.status === 'cancelled'
            ? 'cancelled'
            : '',
  };
}

/* ---------------- usage limit ---------------- */

/** Time until a hit limit resets: "42:10" or "01:42:10"; null when the reset time is unknown. */
export function limitCountdown(resetsAt: string | undefined, now: number): string | null {
  const at = resetsAt ? new Date(resetsAt).getTime() : Number.NaN;
  if (Number.isNaN(at)) return null;
  return new Date(Math.max(0, at - now)).toISOString().slice(11, 19).replace(/^00:/, '');
}

/* ---------------- permission requests ---------------- */

export interface PermissionAction {
  optionId: string;
  label: string;
  /** Left group (allow and other choices) or right group (deny). */
  side: 'allow' | 'deny';
  /** The recommended answer (first allow). */
  primary: boolean;
  /** Plan approval's "no" options are quiet (ghost) buttons. */
  quiet: boolean;
  /** Keyboard hint shown on the button. */
  key?: '⌘⏎' | '⌘⌫';
  /** Deny once: may also be sent with a note to the agent. */
  denyOnce: boolean;
}

/**
 * The buttons for a permission request, in display order, with one wording for desktop and phone.
 * Plan approval (`detail.tool === 'switch_mode'`) keeps the CLI's own labels ("Yes, and auto-accept edits",
 * "No, keep planning"). Otherwise: Allow once (⌘⏎), Allow "<cmd>" this session, any other options with their
 * own labels, then Deny (⌘⌫). `allowKey`/`denyKey` are the option ids ⌘⏎ / ⌘⌫ answer with.
 */
export function permissionActions(req: PermissionRequest): {
  plan: boolean;
  actions: PermissionAction[];
  allowKey?: string;
  denyKey?: string;
} {
  const allowOnce = req.options.find((o) => o.kind === 'allow_once');
  const allowAlways = req.options.find((o) => o.kind === 'allow_always');
  const rejectOnce =
    req.options.find((o) => o.kind === 'reject_once') ?? req.options.find((o) => o.kind === 'reject_always');
  const keys = {
    ...(allowOnce ? { allowKey: allowOnce.id } : {}),
    ...(rejectOnce ? { denyKey: rejectOnce.id } : {}),
  };
  const base = { primary: false, quiet: false, denyOnce: false };

  if (req.detail.tool === 'switch_mode') {
    const yes = req.options.filter((o) => o.kind.startsWith('allow'));
    const no = req.options.filter((o) => o.kind.startsWith('reject'));
    return {
      plan: true,
      ...keys,
      actions: [
        ...yes.map((o, i) => ({
          ...base,
          optionId: o.id,
          label: o.label,
          side: 'allow' as const,
          primary: i === 0,
          ...(i === 0 ? { key: '⌘⏎' as const } : {}),
        })),
        ...no.map((o) => ({ ...base, optionId: o.id, label: o.label, side: 'deny' as const, quiet: true })),
      ],
    };
  }

  const command = req.detail.command;
  const others = req.options.filter((o) => o !== allowOnce && o !== allowAlways && o !== rejectOnce);
  const actions: PermissionAction[] = [];
  if (allowOnce)
    actions.push({
      ...base,
      optionId: allowOnce.id,
      label: 'Allow once',
      side: 'allow',
      primary: true,
      key: '⌘⏎',
    });
  if (allowAlways)
    actions.push({
      ...base,
      optionId: allowAlways.id,
      label: command
        ? `Allow “${command.split(/\s+/).slice(0, 2).join(' ')}” this session`
        : allowAlways.label,
      side: 'allow',
    });
  for (const o of others) actions.push({ ...base, optionId: o.id, label: o.label, side: 'allow' });
  if (rejectOnce)
    actions.push({
      ...base,
      optionId: rejectOnce.id,
      label: 'Deny',
      side: 'deny',
      key: '⌘⌫',
      denyOnce: true,
    });
  return { plan: false, ...keys, actions };
}

/**
 * The phone's answer buttons: "Deny" and "Allow once" side by side, everything else full width below. A plan's
 * answers are sentences, so they all get a row of their own.
 */
export function phoneAnswers(actions: readonly PermissionAction[]): {
  /** Deny first, then allow; empty when the request does not offer exactly that choice. */
  pair: PermissionAction[];
  rest: PermissionAction[];
} {
  const deny = actions.find((a) => a.denyOnce);
  const allow = actions.find((a) => a.primary && a.side === 'allow');
  const pair = deny && allow ? [deny, allow] : [];
  return { pair, rest: actions.filter((a) => !pair.includes(a)) };
}

/* ---------------- optimistic send ---------------- */

/** How long a sent message may stay out of the transcript before it counts as not sent. */
export const SEND_TIMEOUT_MS = 15_000;

/**
 * The deadline of every send that was given to the daemon. A held one has none yet: it goes out, or fails, with the
 * load it waits for.
 */
export class SendDeadlines {
  #timers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #counts: () => boolean;
  readonly #expired: (id: string) => void;

  /** `counts`: a confirmation could have arrived just now; else the deadline starts again. */
  constructor(counts: () => boolean, expired: (id: string) => void) {
    this.#counts = counts;
    this.#expired = expired;
  }

  /** Start the deadline of new sends; a send that settled takes its timer with it. */
  sync(pending: PendingSend[]): void {
    const out = new Set(pending.filter((p) => !p.held).map((p) => p.id));
    for (const id of out) if (!this.#timers.has(id)) this.#start(id);
    for (const [id, timer] of this.#timers) {
      if (out.has(id)) continue;
      clearTimeout(timer);
      this.#timers.delete(id);
    }
  }

  /** The connection is back: the full time again. */
  restart(): void {
    for (const id of [...this.#timers.keys()]) this.#start(id);
  }

  #start(id: string): void {
    clearTimeout(this.#timers.get(id));
    const end = () => {
      if (!this.#counts()) return this.#start(id);
      this.#timers.delete(id);
      this.#expired(id);
    };
    this.#timers.set(id, setTimeout(end, SEND_TIMEOUT_MS));
  }
}

/** One image attached to a message on its way out (session.prompt). */
export type PromptImage = NonNullable<MethodParams<'session.prompt'>['images']>[number];

/** A message this client sent that is not in the transcript yet: shown at once, confirmed by the item the
 * daemon appends. */
export interface PendingSend {
  clientSendId?: string;
  /** Local id (pending:1): the daemon's item id is only known once the message lands. */
  id: string;
  text: string;
  at: string;
  images?: PromptImage[];
  source?: 'desktop' | 'device';
  /** Reuses an earlier attempt's id. Its original confirmation can arrive during catch-up. */
  resubmitted?: boolean;
  /** Waiting for the transcript. No deadline until the RPC goes out. */
  held?: boolean;
}

/** A send that failed: the chat shows "Message not sent" and the text goes back into the composer. */
export interface FailedSend extends PendingSend {
  reason: 'error' | 'timeout' | 'offline';
}

/** Only a refused request or a send still held locally is known not to have landed. */
export function canRetrySend(send: FailedSend): boolean {
  return !send.resubmitted && (send.held === true || send.reason === 'error');
}

export interface SendState {
  pending: PendingSend[];
  failed: FailedSend[];
  /** Ids of the transcript items already seen: only an item that arrives later can confirm a send. */
  seen: string[];
}

export type SendAction =
  /** The user pressed send; items is the transcript as it is now. */
  | { type: 'send'; send: PendingSend; items: ChatItem[] }
  /** A held send goes out now; items is the transcript as it is now. */
  | { type: 'release'; id: string; items: ChatItem[] }
  /** The transcript changed. */
  | { type: 'items'; items: ChatItem[] }
  /** The RPC failed, or nothing confirmed the send in time. */
  | { type: 'failed'; id: string; reason: FailedSend['reason'] }
  /** The socket dropped: nothing in flight can be confirmed any more. */
  | { type: 'offline' }
  /** The user is done with a failed send (Retry sends it again). */
  | { type: 'dismiss'; id: string };

export const noSends: SendState = { pending: [], failed: [], seen: [] };

/**
 * Fold the transcript in: an item nobody has seen yet that repeats a pending send's text confirms it (the
 * oldest such send), so the real item replaces the pending one instead of joining it. An item that matches
 * a failed send instead landed after all, and takes its error away.
 */
function confirm(state: SendState, items: ChatItem[]): SendState {
  const seen = new Set(state.seen);
  let pending = state.pending;
  let failed = state.failed;
  let changed = false;
  for (const it of items) {
    if (seen.has(it.id)) continue;
    seen.add(it.id);
    if (it.kind !== 'user') continue;
    const matches = (p: PendingSend) =>
      (!p.held || p.resubmitted === true) &&
      p.clientSendId === it.clientSendId &&
      p.text === it.text &&
      (!p.source || p.source === it.source) &&
      (p.images?.length ?? 0) === (it.images?.length ?? 0) &&
      (p.images ?? []).every((image, index) => image.mimeType === it.images?.[index]?.mimeType);
    const i = pending.findIndex(matches);
    if (i >= 0) {
      pending = pending.filter((_, j) => j !== i);
      changed = true;
      continue;
    }
    const f = failed.findIndex(matches);
    if (f >= 0) {
      failed = failed.filter((_, j) => j !== f);
      changed = true;
    }
  }
  const ids = [...seen];
  if (!changed && ids.length === state.seen.length) return state;
  return { pending, failed, seen: ids };
}

/** The pending/confirmed/failed state machine of one chat's sends. */
export function sendReducer(state: SendState, action: SendAction): SendState {
  switch (action.type) {
    case 'send': {
      const next = confirm(state, action.items);
      return { ...next, pending: [...next.pending, action.send] };
    }
    case 'release': {
      const next = confirm(state, action.items);
      return {
        ...next,
        pending: next.pending.map((p) => (p.id === action.id ? { ...p, held: false } : p)),
      };
    }
    case 'items':
      return confirm(state, action.items);
    case 'failed': {
      const send = state.pending.find((p) => p.id === action.id);
      // Already confirmed (the RPC answered late) or already failed: there is nothing left to undo.
      if (!send) return state;
      return {
        ...state,
        pending: state.pending.filter((p) => p.id !== action.id),
        failed: [...state.failed, { ...send, reason: action.reason }],
      };
    }
    case 'offline':
      if (!state.pending.length) return state;
      return {
        ...state,
        pending: [],
        failed: [...state.failed, ...state.pending.map((p) => ({ ...p, reason: 'offline' as const }))],
      };
    case 'dismiss':
      return state.failed.some((f) => f.id === action.id)
        ? { ...state, failed: state.failed.filter((f) => f.id !== action.id) }
        : state;
  }
}

/** Where a failed message stands in the composer text as lines of its own, else -1: `do not X` is not a copy of `X`. */
function copyAt(text: string, failed: string): number {
  for (let at = text.lastIndexOf(failed); at >= 0; at = at ? text.lastIndexOf(failed, at - 1) : -1) {
    const end = at + failed.length;
    if ((at === 0 || text[at - 1] === '\n') && (end === text.length || text[end] === '\n')) return at;
  }
  return -1;
}

/**
 * The composer text after a send failed: what the user typed meanwhile stays, and the message that did not
 * go out comes back below it (with an empty box it simply comes back).
 */
export function restoreDraft(current: string, failed: string): string {
  if (!current.trim()) return failed;
  return copyAt(current, failed) >= 0 ? current : `${current}\n${failed}`;
}

/** What the composer holds of a failed message: its text and pictures as they came back, another text, or nothing. */
export type FailedDraft = 'back' | 'edited' | 'empty';

export function failedDraft(
  failed: Pick<PendingSend, 'text' | 'images'>,
  text: string,
  images: readonly PromptImage[],
): FailedDraft {
  if (!text.trim() && !images.length) return 'empty';
  const whole =
    copyAt(text, failed.text) >= 0 && (failed.images ?? []).every((image) => images.includes(image));
  return whole ? 'back' : 'edited';
}

/** The composer text without the untouched copy of a failed message, keeping what was typed around it. */
export function withoutFailed(text: string, failed: string): string {
  const at = copyAt(text, failed);
  if (at < 0) return text;
  return [text.slice(0, at).replace(/\n$/, ''), text.slice(at + failed.length).replace(/^\n/, '')]
    .filter(Boolean)
    .join('\n');
}

export function isQuestionRequest(req: PermissionRequest): boolean {
  return Boolean(req.questions || req.limitRaise);
}

export function sessionLimitLabel(limit: HubLimit): string {
  switch (limit) {
    case 'perParent':
      return 'At once';
    case 'tree':
      return 'Session tree';
    case 'globalSubagents':
      return 'Active sub-agents';
    default:
      return `${PROVIDERS[limit.slice('provider:'.length) as ProviderId].label} sessions`;
  }
}

export function sessionLimitAnswer(draft: string, current: number): number | undefined {
  const value = Number(draft);
  return draft.trim() && Number.isInteger(value) && value >= current && value <= MAX_SESSION_LIMIT
    ? value
    : undefined;
}

/** The agent's own words about a command it asks for; '' when they only repeat the command or the question. */
export function requestReason(req: Pick<PermissionRequest, 'title' | 'detail'>): string {
  const t = req.title.trim();
  return t === req.detail.command || /^(allow|run|approve)\b[^.]*\?$/i.test(t) ? '' : t;
}
