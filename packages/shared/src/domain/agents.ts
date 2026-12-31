/** Agent providers, backends, approval modes and the session model (D4, D5, D22, D32–D34). */

export const PROVIDER_IDS = [
  'claude',
  'codex',
  'gemini',
  'kimi',
  'minimax',
  'grok',
  'muse',
  'copilot',
  'mistral',
] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

/**
 * A provider can have several backends. Claude: native PTY for subscription users,
 * ACP for API keys (D22). Gemini: Antigravity for Google accounts, Gemini CLI for
 * API key / enterprise (D32). Shown to the user as one provider.
 */
export const BACKEND_IDS = [
  'claude-native',
  'claude-acp',
  'codex-acp',
  'antigravity-acp',
  'gemini-cli-acp',
  'kimi-acp',
  'minimax-acp',
  'grok-acp',
  'muse-acp',
  'copilot-acp',
  'mistral-acp',
] as const;
export type BackendId = (typeof BACKEND_IDS)[number];

export const PROVIDERS: Record<ProviderId, { label: string; monogram: string; backends: BackendId[] }> = {
  claude: { label: 'Claude Code', monogram: 'CC', backends: ['claude-native', 'claude-acp'] },
  codex: { label: 'Codex', monogram: 'Cx', backends: ['codex-acp'] },
  gemini: { label: 'Gemini', monogram: 'Gm', backends: ['antigravity-acp', 'gemini-cli-acp'] },
  kimi: { label: 'Kimi Code', monogram: 'Km', backends: ['kimi-acp'] },
  minimax: { label: 'MiniMax Code', monogram: 'Mx', backends: ['minimax-acp'] },
  grok: { label: 'Grok Build', monogram: 'Gr', backends: ['grok-acp'] },
  muse: { label: 'Muse Code', monogram: 'Mu', backends: ['muse-acp'] },
  copilot: { label: 'GitHub Copilot', monogram: 'Gh', backends: ['copilot-acp'] },
  mistral: { label: 'Mistral Vibe', monogram: 'Mi', backends: ['mistral-acp'] },
};

export const BACKEND_PROVIDER: Record<BackendId, ProviderId> = {
  'claude-native': 'claude',
  'claude-acp': 'claude',
  'codex-acp': 'codex',
  'antigravity-acp': 'gemini',
  'gemini-cli-acp': 'gemini',
  'kimi-acp': 'kimi',
  'minimax-acp': 'minimax',
  'grok-acp': 'grok',
  'muse-acp': 'muse',
  'copilot-acp': 'copilot',
  'mistral-acp': 'mistral',
};

/** App-level approval modes (D34). Default: accept-edits. */
export const APPROVAL_MODES = ['ask', 'accept-edits', 'plan', 'yolo'] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];
export const DEFAULT_APPROVAL_MODE: ApprovalMode = 'accept-edits';

/** One row of the st-approvals mapping table: the CLI's own name for a mode, or why it's unavailable. */
export interface ModeMapping {
  mode: ApprovalMode;
  /** CLI's own mode id / flag value, or null if the CLI has no such mode. */
  native: string | null;
  /** Shown when greyed out, or as the honest gap vs. the app's wording (research D9 table). */
  note?: string;
  unverified?: boolean;
}

// These CLIs decide which tools need permission. Cadre answers their ACP requests in Ask mode.
export const CLI_APPROVAL_MODES: ModeMapping[] = [
  { mode: 'ask', native: 'default', note: 'The CLI decides which actions require approval' },
  { mode: 'accept-edits', native: null },
  { mode: 'plan', native: null },
  { mode: 'yolo', native: null },
];

export const VIBE_MODES: ModeMapping[] = [
  { mode: 'ask', native: 'ask' },
  { mode: 'accept-edits', native: 'accept-edits' },
  { mode: 'plan', native: null },
  { mode: 'yolo', native: 'auto-approve' },
];

export type LoginStatus = 'signed-in' | 'signed-out' | 'expired' | 'unknown';
export type LoginMethod = 'native' | 'subscription' | 'api-key' | 'enterprise';

export interface AgentBackendInfo {
  backend: BackendId;
  provider: ProviderId;
  installed: boolean;
  version?: string;
  command?: string;
  /** `expiresAt`: when the login itself runs out and the user has to sign in again (ISO), if the CLI says so. */
  login: { status: LoginStatus; method: LoginMethod | null; plan?: string; expiresAt?: string };
  modes: ModeMapping[];
  capabilities: {
    nestedSubagents: boolean;
    resume: boolean;
    list: boolean;
    fork: boolean;
    hub: boolean;
  };
  /** The CLI's own login command, run in the terminal drawer (ag-login-term). Absent: no CLI login (API key). */
  loginCommand?: string[];
  /** Dev/QA mock agent (ARCHITECTURE §7.3): the UI shows a MOCK chip. */
  mock?: boolean;
  /** Installed but the probe failed (shown in st-agents / ag-new). */
  error?: string;
  /**
   * Models this backend offers, besides the CLI's own default (no `model`). Absent: not known yet;
   * `agents.models` probes and caches them (ACP: session/new; Claude native: the --model aliases).
   */
  models?: ModelOption[];
  /** A running session can switch model (`session.setModel`); otherwise the model is shown read-only. */
  modelSwitch?: boolean;
  /**
   * Reasoning-effort levels this backend takes, lowest first (`SessionSummary.effort`). Claude native: the
   * `--effort` levels. ACP: learned from the agent's own `thought_level` config option (session/new), so
   * absent until a probe or session has seen it. Absent: no effort choice.
   */
  efforts?: string[];
  /** Effort the CLI uses when none is set, when it says so. */
  defaultEffort?: string;
  /** A running session can switch effort (`session.setEffort`). */
  effortSwitch?: boolean;
  /** The list comes from a static table, not from the CLI itself (shown as unverified). */
  effortsUnverified?: boolean;
}

export interface ModelOption {
  /** What the CLI takes: an ACP model id / config value, or a `claude --model` alias. */
  id: string;
  label: string;
  description?: string;
}

/** `claude --model` aliases accepted by Claude Code 2.1.318 (checked against the installed CLI). */
export const CLAUDE_MODEL_ALIASES: ModelOption[] = [
  { id: 'fable', label: 'Fable', description: 'Latest Fable model' },
  { id: 'opus', label: 'Opus', description: 'Latest Opus model' },
  { id: 'sonnet', label: 'Sonnet', description: 'Latest Sonnet model' },
  { id: 'haiku', label: 'Haiku', description: 'Latest Haiku model' },
  { id: 'opusplan', label: 'Opus plan', description: 'Opus in plan mode, Sonnet otherwise' },
];

/** `claude --effort` levels accepted by Claude Code 2.1.x (`claude --help`), lowest first. */
export const CLAUDE_EFFORTS: string[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/** What an effort id may look like (a CLI flag value / ACP config value): never shell-relevant characters. */
export const EFFORT_ID_RE = /^[A-Za-z0-9._-]{1,32}$/;

/** Short label for a model id ("claude-opus-5-5" → as offered, else a readable id without its provider). */
export function modelLabel(id: string | undefined, models: ModelOption[] | undefined): string {
  if (!id) return 'CLI default';
  const offered = models?.find((m) => m.id === id)?.label;
  return offered ?? prettyModel(id.slice(id.lastIndexOf('/') + 1));
}

/**
 * A model id the backend did not list (an older turn, another backend): "claude-opus-5-5" and
 * "claude-opus-5-5-20261101" read "Opus 5.5", an alias "haiku" reads "Haiku"; anything else stays as is.
 */
function prettyModel(id: string): string {
  const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
  const c = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id);
  if (c?.[1] && c[2]) return `${cap(c[1])} ${c[2]}${c[3] ? `.${c[3]}` : ''}`;
  return /^[a-z]+$/.test(id) ? cap(id) : id;
}

export type SessionState =
  | 'starting'
  | 'running'
  | 'waiting'
  | 'idle'
  | 'done'
  | 'error'
  | 'stopped'
  | 'paused'
  /** The CLI's own sign-in ran out: the user has to log in; the session then goes on by itself (D101). */
  | 'login-needed';

export type SessionOrigin = 'user' | 'hub' | 'subagent';

/** A switch queued behind running sub-agents: `session.set*` again with `force: true` applies it now. */
export interface PendingRelaunch {
  reason: 'model' | 'effort' | 'mode';
  value: string;
  /** Live sub-agents it waits for (0: only the parent's own turn). */
  waitingOn: number;
}

/** Shared by the repository and its worktrees, independent of chat titles and turn state. */
export interface SessionTask {
  /** Absent only in pre-board chat files. */
  id?: string;
  description?: string;
  sourceTodoId?: string;
  sourceUrl?: string;
  title: string;
  criteria: { text: string; met: boolean; evidence: string }[];
  completed: boolean;
  revision: number;
  /** Chats that contributed to this task and their handoffs. Other parents can see it too. */
  sessionIds: string[];
  /** Names of earlier tasks combined on upgrade. */
  mergedTitles?: string[];
}

/** Repository tasks are available even when no session remains in a checkout. */
export type BoardTask = SessionTask & { id: string };
/** Local board with no checkout or repository agent grant. */
export const PERSONAL_BOARD = '~personal';
export interface BoardColumn {
  id: string;
  name: string;
  role: 'backlog' | 'progress' | 'review' | 'done' | 'custom';
  taskIds: string[];
}
export interface BoardLayout {
  repoId: string;
  /** Any committed change, including task content. */
  version: number;
  /** Changes to columns and membership/order only. */
  revision: number;
  columns: BoardColumn[];
  bindings: Record<string, string>;
}
export interface TaskBoard extends BoardLayout {
  tasks: Record<string, BoardTask>;
  archived: BoardTask[];
}
export interface RepoTaskSnapshot {
  boards?: BoardLayout[];
  active: { repoId: string; task: SessionTask }[];
  archived: { repoId: string; task: SessionTask }[];
}

export const TASK_LIMITS = { title: 200, criteria: 32, text: 500, evidence: 1000 } as const;

export interface SessionSummary {
  /** Absent uses the enabled interactive connections. Explicit subsets survive CLI restarts. */
  connectorScope?: { automation: boolean; names: string[] };
  id: string;
  repoId: string;
  /** Checkout the agent runs in: the main checkout or its own worktree (D5). */
  worktreePath: string;
  provider: ProviderId;
  backend: BackendId;
  title: string;
  /** The main repository when this linked checkout was opened as a separate project. */
  taskRepoId?: string;
  taskStartId?: string;
  /** Current repository task version, including after archive or deletion. Absent before the first task. */
  taskRevision?: number;
  /** One nonblocking offer in this chat. For an existing task, criteria are additions only. */
  taskOffer?: { id: string; taskId?: string; title: string; criteria: string[]; revision: number };
  task?: SessionTask;
  /** A handoff continues a chat without becoming a delegated child. */
  handoffFromId?: string;
  state: SessionState;
  mode: ApprovalMode;
  model?: string;
  /** Reasoning effort (low, medium, high, …); absent: the CLI's own default. Levels per backend: `AgentBackendInfo.efforts`. */
  effort?: string;
  /** Hub parent (D23) or owning agent for its own sub-agents (D5a). */
  parentId?: string;
  origin: SessionOrigin;
  /** Sub-agents: the agent type the CLI ran ("general-purpose", "Explore", …); the title is the task. */
  agentType?: string;
  depth: number;
  /** The CLI's own session id, for resume. */
  externalId?: string;
  /** One-line live status: "running typecheck", "needs you", … */
  statusLine?: string;
  /** A session interrupted by a provider usage limit. */
  usagePause?: { windowId: string; resetsAt?: string; at: string } | undefined;
  /** Since when the session entered the waiting state, even as its status line changes. */
  waitingAt?: string | undefined;
  /** Since when the session waits for a new login. Set exactly while `state` is `login-needed`. */
  loginNeededAt?: string | undefined;
  /** Scheduled continuation of a paused top-level session, subject to autoResumeParents. */
  autoResumeAt?: string | undefined;
  /** The app stopped while this session was working; hub recovery may continue it after startup. */
  interruptedAt?: string;
  /** The last few tool calls (newest last, at most RECENT_MAX): the sidebar's one-line "what it runs". */
  recent?: RecentCommand[];
  /** How many tool calls the transcript holds (the sidebar's "N more"). */
  toolCount?: number;
  /** What its own edits changed, as far as they still stand (the sidebar's "3 files changed"). Absent: nothing. */
  changes?: { files: number; additions: number; deletions: number } | undefined;
  /** How far its latest plan has got (the last `plan` item): the Live Activity's "Step 3 of 7". Absent: no plan. */
  plan?: PlanProgress | undefined;
  autoDelegate: boolean;
  /**
   * What its CLI still has going after the turn that ends by itself and then brings the chat back: builds, tests,
   * waits and one-time timers (not sub-agents, they have their own sessions). The chat is not finished meanwhile.
   */
  background?: number | undefined;
  /**
   * What else runs in its CLI: servers, watches and repeating schedules. It holds nothing back, but it would end
   * with the CLI, so the CLI is not put to sleep and its checkout stays.
   */
  lingering?: number | undefined;
  /** A repeating schedule started the latest turn: its end is no news. */
  scheduled?: boolean | undefined;
  /** Since when it has not worked (idle, done, failed or stopped). Absent while it works or waits; see `inactiveSince`. */
  inactiveAt?: string | undefined;
  /** Put away: its CLI is stopped, the chat is kept and the tree lists it under Archived. */
  archived?: boolean;
  /** A model / effort / mode switch that restarts the CLI and waits for its sub-agents (or the turn) to finish. */
  pendingRelaunch?: PendingRelaunch;
  createdAt: string;
  updatedAt: string;
}

/** States in which a session does nothing and does not go on by itself. */
export const INACTIVE_STATES: readonly SessionState[] = ['idle', 'done', 'error', 'stopped'];

/** Work that can continue on its own still needs its checkout. Saved history does not. */
export function sessionNeedsCheckout(
  s: Pick<SessionSummary, 'state' | 'archived' | 'background' | 'lingering'>,
) {
  return !s.archived && (!INACTIVE_STATES.includes(s.state) || hasTasks(s));
}

/**
 * Text of the `task-notification` item that only marks a turn which a message from another agent started. The
 * message has an item of its own, so the chat leaves this one out.
 */
export const WOKEN_TEXT = 'Message received';

/** Anything still runs in its CLI after the turn, whether or not the chat counts as finished. */
export const hasTasks = (s: Pick<SessionSummary, 'background' | 'lingering'>): boolean =>
  !!(s.background || s.lingering);

/** An agent inactive for this long leaves the agent board; its parent is asked to archive it (D102). */
export const INACTIVE_AFTER_MS = 15 * 60_000;

/** Epoch ms since when a session is inactive; undefined while it works, waits or is paused. */
export function inactiveSince(
  s: Pick<SessionSummary, 'state' | 'inactiveAt' | 'updatedAt'>,
): number | undefined {
  // Sessions saved by older versions have no `inactiveAt`.
  return INACTIVE_STATES.includes(s.state) ? Date.parse(s.inactiveAt ?? s.updatedAt) : undefined;
}

/** One tool call as the sidebar shows it: a command or tool title with its outcome. */
export interface RecentCommand {
  /** Id of the transcript item (`ChatItem.id`). */
  id: string;
  /** Readable one-liner (`Edit Chat.tsx`, `rm -rf dist`), see `formatTool`. */
  title: string;
  /** True for shell commands only: those are shown in the mono font. */
  mono?: boolean;
  status: ToolStatus;
  /** When it started (ISO). */
  at: string;
}

export const RECENT_MAX = 5;

/** Tool calls worth listing: not thinking, not the spawn of another session. */
const LISTED_KINDS: ReadonlySet<ToolKind> = new Set([
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'fetch',
  'other',
]);

/**
 * The last RECENT_MAX listed tool calls of a transcript (oldest first) and how many there are in all.
 * `execute` calls show their command; Claude's `Bash(npm test)` style titles lose the wrapper.
 */
export function summarizeTools(items: readonly ChatItem[]): { recent: RecentCommand[]; total: number } {
  const calls = items.filter(
    (it): it is Extract<ChatItem, { kind: 'tool' }> =>
      it.kind === 'tool' && LISTED_KINDS.has(it.toolCall.kind) && !isTodoTool(it.toolCall),
  );
  return {
    total: calls.length,
    recent: calls.slice(-RECENT_MAX).map((it) => {
      const f = formatTool(it.toolCall.kind, it.toolCall.title);
      return {
        id: it.id,
        title: f.text,
        ...(f.mono ? { mono: true } : {}),
        status: it.toolCall.status,
        at: it.toolCall.startedAt,
      };
    }),
  };
}

export interface ChangedFile {
  path: string;
  additions: number;
  deletions: number;
  /** Created in this session (its first change came from /dev/null). */
  added: boolean;
  /** Every change to it was reverted from its card. */
  reverted: boolean;
}

/**
 * Files a session's edits changed, per path. Only completed calls count: a pending or awaiting call's changes
 * are a proposal, and a failed or cancelled one was not applied (the card says "not applied"). A reverted
 * change (`reverted`, set by session.revertEdit) adds no lines; a file whose every change was reverted stays
 * listed with `reverted: true`. A change of zero lines that was not reverted changed nothing and is skipped.
 */
export function sessionChangedFiles(tools: readonly ToolCall[]): ChangedFile[] {
  const by = new Map<string, ChangedFile>();
  for (const t of tools) {
    if (t.status !== 'completed') continue;
    for (const c of t.changes ?? []) {
      const reverted = c.reverted === true;
      if (!reverted && c.additions + c.deletions === 0) continue;
      const cur = by.get(c.path);
      by.set(c.path, {
        path: c.path,
        additions: (cur?.additions ?? 0) + (reverted ? 0 : c.additions),
        deletions: (cur?.deletions ?? 0) + (reverted ? 0 : c.deletions),
        added: cur ? cur.added : /^--- \/dev\/null$/m.test(c.patch ?? ''),
        reverted: (cur ? cur.reverted : true) && reverted,
      });
    }
  }
  return [...by.values()];
}

/** Totals for the header's files pill: files still changed (reverted ones left out) and their lines. */
export function changedFilesTotals(files: readonly ChangedFile[]): {
  n: number;
  a: number;
  d: number;
  paths: string[];
} {
  const live = files.filter((f) => !f.reverted);
  return {
    n: live.length,
    a: live.reduce((n, f) => n + f.additions, 0),
    d: live.reduce((n, f) => n + f.deletions, 0),
    paths: live.map((f) => f.path),
  };
}

/** Claude's TodoWrite: its plan is shown as the plan card, so the tool row itself is hidden everywhere. */
export function isTodoTool(c: { kind: string; title: string }): boolean {
  return c.kind === 'other' && /^TodoWrite\b/.test(c.title.trim());
}

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
/** A leading `cd <dir> &&` (the agent re-enters the project folder every call) says nothing; drop it. */
export const stripCd = (cmd: string): string => {
  const rest = cmd.replace(/^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;)\s*/, '');
  return rest || cmd;
};
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const hostOf = (u: string) => {
  try {
    return new URL(u).host || u;
  } catch {
    return /^[a-z][a-z0-9+.-]*:\/\/([^/\s]+)/i.exec(u)?.[1] ?? u;
  }
};

/**
 * A tool call as a person reads it. `title` is either Claude's `Name(arg)` form or a bare argument (then `kind`
 * says what it is). Shell → the command itself (the only `mono` case); Edit/Write/Read → verb + file name
 * (`Edit Chat.tsx`); Grep/Glob → `Search "pattern"`; WebFetch → host; Agent/Task → `Sub-agent: …`; MCP → the
 * short tool name.
 */
export function formatTool(kind: string, title: string): { text: string; mono: boolean } {
  const m = /^([A-Za-z_][\w-]*)\(([\s\S]*)\)$/.exec(title.trim());
  const name = m?.[1];
  if (/^AskUserQuestion\b/.test(title)) return { text: 'Question for you', mono: false };
  const arg = oneLine(m ? (m[2] ?? '') : title);
  const out = (text: string, mono = false) => ({ text: text.slice(0, 200), mono });
  // ACP agents may title a step "Edit README.md" themselves: don't say the verb twice. Name(arg) has only the path.
  const file = (verb: string) => {
    const path =
      !name && arg.toLowerCase().startsWith(`${verb.toLowerCase()} `) ? arg.slice(verb.length + 1) : arg;
    return out(path ? `${verb} ${baseName(path)}` : verb);
  };
  if (name) {
    if (name.startsWith('mcp__')) return out(name.split('__').slice(2).join('__') || name);
    switch (name) {
      case 'Bash':
      case 'BashOutput':
      case 'KillShell':
        return out(stripCd(arg), true);
      case 'Edit':
      case 'MultiEdit':
      case 'NotebookEdit':
        return file('Edit');
      case 'Write':
        return file('Write');
      case 'Read':
      case 'NotebookRead':
        return file('Read');
      case 'LS':
        return file('List');
      case 'Grep':
      case 'Glob':
        return out(`Search "${arg}"`);
      case 'WebSearch':
        return out(`Search web "${arg}"`);
      case 'WebFetch':
        return out(hostOf(arg));
      case 'Agent':
      case 'Task':
        return out(arg ? `Sub-agent: ${arg}` : 'Sub-agent');
      default:
        // Other named tools (TodoWrite, a hub or MCP tool): the name, not its argument.
        return out(name);
    }
  }
  switch (kind) {
    case 'execute':
      return out(stripCd(arg), true);
    case 'edit':
      return file('Edit');
    case 'read':
      return file('Read');
    case 'delete':
      return file('Delete');
    case 'move':
      return file('Move');
    case 'search':
      return out(`Search "${arg}"`);
    case 'fetch':
      return out(/^[a-z][a-z0-9+.-]*:\/\//i.test(arg) ? hostOf(arg) : `Search web "${arg}"`);
    case 'agent':
      return out(arg ? `Sub-agent: ${arg}` : 'Sub-agent');
    default:
      return out(arg);
  }
}

/** `Bash(npm test)` → `npm test`; other titles are kept, on one line. */
export function commandText(title: string): string {
  const m = /^[A-Za-z_]+\(([\s\S]*)\)$/.exec(title.trim());
  return (m?.[1] ?? title).replace(/\s+/g, ' ').trim().slice(0, 200);
}

export interface ExternalSession {
  externalId: string;
  backend: BackendId;
  title: string;
  updatedAt: string;
  cwd?: string;
}

export type ToolKind =
  | 'read'
  | 'edit'
  | 'delete'
  | 'move'
  | 'search'
  | 'execute'
  | 'think'
  | 'fetch'
  | 'hub'
  | 'agent'
  | 'other';

export type ToolStatus = 'pending' | 'awaiting-permission' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface FileChange {
  path: string;
  additions: number;
  deletions: number;
  /** Unified diff text of this edit, for the inline diff card. */
  patch?: string;
  /** True while the edit can still be reverted from the card (ag-revert). */
  revertible: boolean;
  /** Set once the user reverted this edit from its card. */
  reverted?: boolean;
}

export interface ToolCall {
  id: string;
  sessionId: string;
  kind: ToolKind;
  title: string;
  status: ToolStatus;
  locations?: { path: string; line?: number }[];
  changes?: FileChange[];
  /** Tail of live output (read-only, ag-output). */
  output?: string;
  /** For `agent` tool calls: the child session it created (D5a). */
  childSessionId?: string;
  startedAt: string;
  endedAt?: string;
}

export interface PlanEntry {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
  /** Present-tense form of `content` ("Running the tests"), from Claude Code's TodoWrite. */
  activeForm?: string;
}

/** A plan's progress as one line can say it: `done` of `total`, and the step in hand. */
export interface PlanProgress {
  done: number;
  total: number;
  /** 1-based position of the step in hand (the in-progress entry, else the first pending one); 0 once all are done. */
  current: number;
  /** That step in words, in its present-tense form when the agent gave one; at most PLAN_STEP_MAX characters. */
  step?: string;
}

export const PLAN_STEP_MAX = 120;

/** The progress of a plan's entries; undefined for an empty plan. */
export function planProgress(entries: readonly PlanEntry[]): PlanProgress | undefined {
  if (!entries.length) return undefined;
  const done = entries.filter((e) => e.status === 'completed').length;
  let at = entries.findIndex((e) => e.status === 'in_progress');
  if (at < 0) at = entries.findIndex((e) => e.status === 'pending');
  const entry = at < 0 ? undefined : entries[at];
  const words = (entry?.activeForm || entry?.content || '').trim().replace(/\s+/g, ' ');
  return {
    done,
    total: entries.length,
    current: at + 1,
    ...(words
      ? { step: words.length > PLAN_STEP_MAX ? `${words.slice(0, PLAN_STEP_MAX - 1)}…` : words }
      : {}),
  };
}

/** An image attached to a user message; the bytes live in the daemon's data dir (session.imageUrl). */
export interface ChatImage {
  /** `<uuid>.<ext>`: also the file name on disk. */
  id: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  /** Suggested file name for Save. */
  name: string;
}

/** One part of an image or file from a chat, for a phone without HTTP (`session.fileData`). */
export interface SessionFileData {
  name: string;
  mimeType: string;
  /** Of the whole file, in bytes. */
  size: number;
  offset: number;
  /** Base64. */
  data: string;
}

/** One row in the chat transcript of a session. */
export type ChatItem =
  | {
      kind: 'user';
      /** Exact task version the user asked to remove. */
      deleteTaskRevision?: number;
      deleteTaskId?: string;
      deleteTaskRepoId?: string;
      id: string;
      /** Echo for optimistic confirmation across reconnects. Never the server item id. */
      clientSendId?: string;
      at: string;
      text: string;
      source: 'desktop' | 'device';
      images?: ChatImage[];
      /**
       * Sent while the agent was busy: `queued` until the agent picks it up (then `sent` with `sentAt`);
       * `not-sent` when delivery was blocked (Send / Discard), `unconfirmed` when the terminal
       * could not confirm submission, and `discarded` when the user hid an unsent message.
       */
      queueUntil?: 'step' | 'turn';
      delivery?: 'queued' | 'sent' | 'not-sent' | 'unconfirmed' | 'discarded';
      /** When a queued message was handed to the agent; the chat shows it at that point. */
      sentAt?: string;
    }
  | {
      kind: 'agent';
      id: string;
      at: string;
      text: string;
      streaming?: boolean;
      /** The CLI saved a shortened version of this in-turn message. */
      shortened?: true;
      /** Model id that wrote this reply, when the backend knows it (the turn header shows it). */
      model?: string;
    }
  | { kind: 'thought'; id: string; at: string; text: string }
  | { kind: 'tool'; id: string; at: string; toolCall: ToolCall }
  | { kind: 'plan'; id: string; at: string; entries: PlanEntry[] }
  | {
      kind: 'hub';
      id: string;
      at: string;
      /** TASK = parent→child, REPORT = child→parent (wireframes v2.1). */
      direction: 'task' | 'report' | 'message';
      fromSessionId: string;
      toSessionId: string;
      text: string;
      /** Agent-to-agent text is always untrusted (research D23). Render as quoted data. */
      untrusted: true;
    }
  | { kind: 'system'; id: string; at: string; level: 'info' | 'warn' | 'error'; text: string; code?: string };

/** Default approval mode for a new session: the backend's own default, else its provider's, else the app default (D34). */
export function resolveDefaultMode(
  settings: {
    defaultMode: ApprovalMode;
    perProviderMode: Partial<Record<ProviderId, ApprovalMode>>;
    backends: Partial<Record<BackendId, { defaultMode?: ApprovalMode }>>;
  },
  backend: BackendId,
): ApprovalMode {
  return (
    settings.backends[backend]?.defaultMode ??
    settings.perProviderMode[BACKEND_PROVIDER[backend]] ??
    settings.defaultMode
  );
}

/** Shared empty layout for a board with no committed snapshot yet. */
export function emptyTaskBoard(repoId: string): TaskBoard {
  return {
    repoId,
    version: 0,
    revision: 0,
    columns: [
      { id: 'backlog', name: 'Backlog', role: 'backlog', taskIds: [] },
      { id: 'progress', name: 'In progress', role: 'progress', taskIds: [] },
      { id: 'review', name: 'Review', role: 'review', taskIds: [] },
      { id: 'done', name: 'Done', role: 'done', taskIds: [] },
    ],
    tasks: {},
    archived: [],
    bindings: {},
  };
}
