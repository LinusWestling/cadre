import {
  type ChatItem,
  type PermissionRequest,
  type ToolCall,
  type ToolKind,
  WOKEN_TEXT,
} from '@aieditor/shared';

/**
 * The timeline's plain event model is the shared `ChatItem[]` (any backend can feed it: ACP, Claude
 * native, the hub). This file turns it into what the chat shows: user bubbles and agent turns, where
 * tool calls, thoughts and hub exchanges fold together between visible messages.
 */

export type ToolItem = Extract<ChatItem, { kind: 'tool' }>;
export type UserItem = Extract<ChatItem, { kind: 'user' }>;

// Codex can concatenate its browser status with the next answer in one streamed item.
// Only consume leading directives so examples in prose and Markdown code stay literal.
const browserPrefix = '::browser-complete{title="';
function appendAgent(main: ChatItem[], item: Extract<ChatItem, { kind: 'agent' }>) {
  const { id, at } = item;
  let text = item.text;
  let count = 0;
  while (text.trimStart().startsWith('::')) {
    const start = text.trimStart();
    const status = /^::browser-complete\{title="((?:[^"\\\r\n]|\\.)*)"\}/.exec(start);
    if (!status) {
      if (
        item.streaming &&
        (browserPrefix.startsWith(start) || (start.startsWith(browserPrefix) && !start.includes('\n')))
      )
        return;
      break;
    }
    const title = status[1]?.replace(/\\(["\\])/g, '$1').trim();
    if (title) main.push({ kind: 'system', level: 'info', id: `${id}:browser:${count}`, at, text: title });
    count++;
    text = start.slice(status[0].length).trimStart();
  }
  if (!count) main.push(item);
  else if (text) main.push({ ...item, text });
}

/**
 * Messages the user sent during a running step: until the CLI picks one up (`queued`) or after the
 * user stopped the turn (`not-sent`) it is not part of the conversation yet, so it is shown after the
 * live turn. Once sent, it sits where the agent actually received it (`sentAt`), so it never splits
 * the turn that was running. Discarded messages are hidden.
 */
export function orderItems(rawItems: ChatItem[]): { main: ChatItem[]; pending: UserItem[] } {
  const items = repairItems(rawItems);
  const main: ChatItem[] = [];
  const pending: UserItem[] = [];
  const moved: UserItem[] = [];
  const unconfirmed: UserItem[] = [];
  for (const it of items) {
    if (it.kind === 'user' && it.delivery === 'discarded') continue;
    if (it.kind === 'user' && (it.delivery === 'queued' || it.delivery === 'not-sent')) pending.push(it);
    else if (it.kind === 'user' && it.delivery === 'unconfirmed') unconfirmed.push(it);
    else if (it.kind === 'user' && it.delivery === 'sent' && it.sentAt) moved.push(it);
    else if (it.kind === 'agent' && !it.shortened) appendAgent(main, it);
    else main.push(it);
  }
  for (const u of moved) {
    const t = u.sentAt as string;
    const i = main.findIndex((x) => x.at > t);
    main.splice(i < 0 ? main.length : i, 0, u);
  }
  for (const u of unconfirmed) {
    const i = main.findIndex((x) => x.kind === 'user' && (x.sentAt ?? x.at) > u.at);
    if (i < 0) pending.push(u);
    else main.splice(i, 0, u);
  }
  return { main, pending: pending.sort((a, b) => a.at.localeCompare(b.at)) };
}

/**
 * Puts the chat in true chronological order and drops echoed replies. Items arrive in the order the
 * daemon saw them, which is not always the order things happened: a transcript re-read (after a
 * resume) or a late transcript line re-emits an old reply after the newest prompt. Older saved chats
 * contain such copies, so this repairs them on display.
 * - stable sort by `at` (ISO timestamps; equal or unparsable ones keep their arrival order);
 * - within an uninterrupted stretch of prose, matching text within a few seconds may be a replay.
 *   A prompt or tool call between replies makes the later reply a separate message.
 */
export function repairItems(items: ChatItem[]): ChatItem[] {
  const sorted = items
    .map((it, i) => ({ it, i }))
    .sort((a, b) => (a.it.at < b.it.at ? -1 : a.it.at > b.it.at ? 1 : a.i - b.i))
    .map((x) => x.it);
  const out: ChatItem[] = [];
  const recent = new Map<string, number>();
  for (const it of sorted) {
    if (it.kind === 'user' || it.kind === 'tool' || it.kind === 'hub') recent.clear();
    if (it.kind === 'agent' || it.kind === 'thought') {
      const kind = it.kind === 'agent' && it.shortened ? 'shortened' : it.kind;
      const key = `${kind}\n${it.text}`;
      const t = Date.parse(it.at);
      const prev = recent.get(key);
      if (prev !== undefined && Math.abs(t - prev) <= ECHO_MS) continue;
      recent.set(key, t);
    }
    out.push(it);
  }
  return out;
}

const ECHO_MS = 5000;

/**
 * The chat without the calls a request on screen already shows in full: its card has the command, so the call's
 * own row would say it again. An edit that waits keeps its row: that is where its diff is.
 */
export function withoutAsked(
  items: ChatItem[],
  perms: readonly Pick<PermissionRequest, 'toolCallId' | 'detail'>[],
): ChatItem[] {
  const asked = new Set(perms.filter((p) => p.detail.command).map((p) => p.toolCallId));
  return asked.size ? items.filter((it) => it.kind !== 'tool' || !asked.has(it.toolCall.id)) : items;
}

export type Part =
  | { t: 'item'; item: ChatItem }
  /** Session activity, including both sides of hub exchanges. */
  | { t: 'fold'; id: string; items: ActivityItem[]; calls: ToolCall[] };

export type TaskNote = Extract<ChatItem, { kind: 'system' }>;
export type ActivityItem = Extract<ChatItem, { kind: 'tool' | 'hub' | 'thought' }> | TaskNote;

/** "Build the website · finished": Claude Code told its agent about a background task, which starts a turn. */
export const isTaskNote = (it: ChatItem): it is TaskNote =>
  it.kind === 'system' && it.code === 'task-notification';

const foldable = (it: ChatItem): it is ActivityItem =>
  (it.kind === 'tool' && it.toolCall.status !== 'awaiting-permission') ||
  it.kind === 'hub' ||
  it.kind === 'thought' ||
  isTaskNote(it);

export type Block =
  | { t: 'user'; item: Extract<ChatItem, { kind: 'user' }> }
  | { t: 'turn'; id: string; at: string; parts: Part[]; last: boolean; model?: string };

const DONE = new Set(['completed', 'failed', 'cancelled']);
export const isFinished = (c: ToolCall) => DONE.has(c.status);

export function groupTimeline(items: ChatItem[]): Block[] {
  const out: Block[] = [];
  let turn: ChatItem[] = [];
  const flush = (last: boolean) => {
    if (!turn.length) return;
    const first = turn[0] as ChatItem;
    // The model that wrote this turn (agent items may carry it), else the session's current model.
    let model: string | undefined;
    for (const it of turn) if (it.kind === 'agent' && it.model) model = it.model;
    out.push({
      t: 'turn',
      id: first.id,
      at: first.at,
      parts: foldTurn(turn),
      last,
      ...(model ? { model } : {}),
    });
    turn = [];
  };
  for (const it of items) {
    if (it.kind === 'user') {
      flush(false);
      out.push({ t: 'user', item: it });
    } else {
      // The message that woke the agent is an item of its own.
      if (isTaskNote(it) && it.text === WOKEN_TEXT) continue;
      // A task that ended starts a new turn, but without a reply in between it is more of the same work.
      const last = turn.at(-1);
      if (isTaskNote(it) && last && !foldable(last)) flush(false);
      turn.push(it);
    }
  }
  flush(true);
  return out;
}

function foldTurn(items: ChatItem[]): Part[] {
  const parts: Part[] = [];
  let run: ActivityItem[] = [];
  const end = () => {
    const calls = run.filter((x): x is ToolItem => x.kind === 'tool').map((x) => x.toolCall);
    if (run.length) {
      parts.push({ t: 'fold', id: `fold:${(run[0] as ChatItem).id}`, items: run, calls });
    }
    run = [];
  };
  items.forEach((it) => {
    if (foldable(it)) run.push(it);
    else {
      end();
      parts.push({ t: 'item', item: it });
    }
  });
  end();
  return parts;
}

const LABEL: Record<ToolKind, string> = {
  read: 'read',
  edit: 'edit',
  delete: 'edit',
  move: 'edit',
  search: 'search',
  execute: 'shell',
  think: 'think',
  fetch: 'fetch',
  hub: 'hub',
  agent: 'agent',
  other: 'other',
};

/** "6 tool calls (3 read, 2 shell, 1 edit)", plus how many failed. */
export function foldSummary(calls: ToolCall[]): { text: string; failed: number; stopped: number } {
  const counts = new Map<string, number>();
  for (const c of calls)
    counts.set(LABEL[c.kind] ?? 'other', (counts.get(LABEL[c.kind] ?? 'other') ?? 0) + 1);
  const kinds = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${n} ${k}`)
    .join(', ');
  const n = calls.length;
  return {
    text: `${n} tool call${n === 1 ? '' : 's'}${kinds ? ` (${kinds})` : ''}`,
    failed: calls.filter((c) => c.status === 'failed').length,
    stopped: calls.filter((c) => c.status === 'cancelled').length,
  };
}

/**
 * Display paths relative to the repo: strips the session's checkout and the repo root, then shortens
 * any remaining home directory to `~`. Applied to text only, never to what is sent back to the agent.
 */
export function makeRel(roots: Array<string | undefined>): (s: string) => string {
  const rs = [
    ...new Set(roots.filter((r): r is string => Boolean(r)).map((r) => r.replace(/[\\/]+$/, ''))),
  ].sort((a, b) => b.length - a.length);
  return (s: string) => {
    if (!s) return s;
    let out = s;
    for (const r of rs) {
      if (!out.includes(r)) continue;
      out = out.split(`${r}/`).join('').split(`${r}\\`).join('');
      // A bare root ("cd /Users/me/repo") becomes "."
      out = out.replace(new RegExp(`${escapeRe(r)}(?=$|[\\s"'\`),:;])`, 'g'), '.');
    }
    return out.replace(/(^|[\s"'`(=:])\/(?:Users|home)\/[^/\s"'`]+(?=\/|$|[\s"'`)])/g, '$1~');
  };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** "14:05", and the full date for a hover title. */
export function timeLabel(at: string): { short: string; full: string } {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return { short: '', full: '' };
  return {
    short: d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    full: d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' }),
  };
}

/** Elapsed time for the working row: "12s", "2m 05s", "1h 03m". */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}
