import type {
  AgentBackendInfo,
  ApprovalMode,
  BackendId,
  ChatImage,
  ChatItem,
  GitOpResult,
  HubLimit,
  HubPromptResult,
  HubToolInput,
  ModelOption,
  ParsedParams,
  PermissionRequest,
  ProviderId,
  ProviderUsage,
  QuestionAnswers,
  RepoTaskSnapshot,
  SessionOrigin,
  SessionState,
  SessionSummary,
  SessionTask,
} from '@aieditor/shared';
import type {
  AgentBackend,
  HubLaunch,
  McpServerLaunch,
  PromptAuthority,
  RelaunchOpts,
} from '../agents/backend.ts';
import type { Transcript } from './timeline.ts';

/**
 * The session registry: the one place that owns agent sessions. Lives on `DaemonContext.sessions`.
 * Contract owner: W2. W3 registers the claude-native backend; W4 (hub) creates child sessions,
 * delivers hub messages and waits on sessions through this interface. The UI reaches it only
 * through the `session.*` / `permission.*` RPC methods (modules/sessions/index.ts).
 *
 * Everything that changes emits on the bus: `session.created|updated|removed|item|tasksChanged`,
 * `toolcall.updated`, `permission.requested|resolved`.
 */
export type HubLimitFor = (parentId: string, limit: HubLimit) => number | undefined;

export type ReadIntegrations = (
  scope?: SessionSummary['connectorScope'],
) => Promise<{ mcpServers: McpServerLaunch[]; guidance: string }>;

export interface SessionRegistry {
  /* ---- backends ---- */
  /** Called once per backend at startup (W2 registers the ACP ones, W3 claude-native). */
  registerBackend(backend: AgentBackend): void;
  backend(id: BackendId): AgentBackend | undefined;
  /** Probe every registered backend (installed / version / login / ModeMapping[]). Cached briefly. */
  probeAll(force?: boolean): Promise<AgentBackendInfo[]>;

  /* ---- sessions ---- */
  list(filter?: { repoId?: string; parentId?: string }): SessionSummary[];
  get(sessionId: string): SessionSummary | undefined;
  /** The CLI's own ids of this session's conversations: the current one and those it replaced (`/clear`). */
  externalIds(sessionId: string): string[];
  /** The CLI's record of these conversations is being erased: none can be resumed until the returned function is called. */
  erasing(backend: BackendId, ids: readonly string[]): () => void;
  /** Chat transcript. Hub `read_session` uses this (W4 checks the same-repo rule, D25). */
  items(sessionId: string): ChatItem[];
  /** The transcript with a cursor; with the cursor of an earlier answer only what changed after it (session.get). */
  transcript(sessionId: string, since?: string): Transcript;
  /** Start a session. `cwd` is already resolved (main checkout or a worktree of `repoId`). */
  create(req: CreateSessionRequest): Promise<SessionSummary>;
  prompt(
    sessionId: string,
    text: string,
    from: PromptSource,
    images?: PromptImage[],
    background?: boolean,
    clientSendId?: string,
    canDeliver?: PromptAuthority,
  ): Promise<void>;
  cancel(sessionId: string): Promise<void>;
  /** On explicit user input only, replace a linked checkout that has been cleaned up. */
  setCheckoutRecovery(recover: CheckoutRecovery): void;
  /** Reserve and remove only a fully archived tree. Returns the ids actually removed. */
  removeArchived(sessionId: string): Promise<string[]>;
  /** Running CLIs with a known process id (memory guard). */
  processes(): { session: SessionSummary; pid: number }[];
  /** Close an idle session's CLI to free memory; the chat stays and the next message resumes it. */
  sleep(sessionId: string, note: string, minIdleMs?: number): Promise<boolean>;
  /** A message for an agent in the middle of a turn; false (nothing sent) when it is not working. */
  tellWorking(sessionId: string, text: string): Promise<boolean>;
  /** A note in the chat about what the memory guard saw or did. */
  memoryWarning(sessionId: string, text: string): void;
  /**
   * Close a working session's CLI for memory; with `resume` the caller's next prompt starts it again.
   * `'superseded'`: the CLI was closed, but meanwhile the session was stopped, archived, removed or
   * started again, so the caller must not send that prompt. False: nothing was closed.
   */
  haltForMemory(sessionId: string, note: string, resume: boolean): Promise<boolean | 'superseded'>;
  /**
   * Archive: stop the CLI but keep the session and its chat (state `done`, `archived: true`), its
   * children too. Unarchive only clears the flag; a user prompt restarts it (resume).
   */
  archive(sessionId: string, archived: boolean): Promise<SessionSummary>;
  /** Switching to yolo throws `forbidden` unless `confirmYolo` (ag-yolo-confirm, D34). */
  setMode(
    sessionId: string,
    mode: ApprovalMode,
    opts?: { confirmYolo?: boolean } & RelaunchOpts,
  ): Promise<SessionSummary>;
  setAutoDelegate(sessionId: string, enabled: boolean): SessionSummary;
  board(repo: string): import('@aieditor/shared').TaskBoard;
  createBoardTask(
    p: ParsedParams<'session.createBoardTask'>,
    guard?: () => void,
  ): Promise<{ taskId: string }>;
  changeBoard(p: ParsedParams<'session.changeBoard'>, guard?: () => void): Promise<void>;
  bindTask(p: ParsedParams<'session.bindTask'>): Promise<SessionSummary>;
  listTasks(): RepoTaskSnapshot;
  archiveTask(repoId: string, revision: number, taskId?: string): Promise<void>;
  deleteArchivedTasks(tasks: ParsedParams<'session.deleteArchivedTasks'>['tasks']): Promise<void>;
  restoreTask(repoId: string, revision: number, taskId?: string, guard?: () => void): Promise<void>;
  setTask(params: ParsedParams<'session.setTask'>): Promise<SessionSummary>;
  /** Agent access is scoped by the caller's repository, including for delegated sessions. */
  setTaskOffer(sessionId: string, offer: HubToolInput<'offer_task'> | undefined): Promise<boolean>;
  dismissTaskOffer(sessionId: string, offerId: string): Promise<void>;
  getRepoTask(sessionId: string): SessionTask | undefined;
  updateRepoTask(
    sessionId: string,
    revision: number,
    changes: Pick<SessionTask, 'title' | 'criteria' | 'completed'> | null,
    options?: { user?: boolean; taskId?: string; check?: () => void },
  ): Promise<void>;
  /** Switch a session's model (live where the backend supports it; a stopped one uses it on restart). */
  setModel(sessionId: string, model: string, opts?: RelaunchOpts): Promise<SessionSummary>;
  /** Switch a session's reasoning effort (live where the backend supports it; a stopped one uses it on restart). */
  setEffort(sessionId: string, effort: string, opts?: RelaunchOpts): Promise<SessionSummary>;
  /** The models a backend offers (agents.models): cached, probed once when unknown. */
  models(backend: BackendId, refresh?: boolean): Promise<ModelOption[]>;
  /** Send the timed continuation to a top-level session still paused on its usage limit. */
  resumeParentAfterLimit(id: string): Promise<void>;
  /** Restart a stopped / crashed / signed-out session and resend its pending prompt (session.retry). */
  retry(sessionId: string, reason?: 'restart' | 'user'): Promise<SessionSummary>;
  /** Undo one agent edit from its inline diff card (ag-revert). Conflicts answer `conflict`. */
  revertEdit(sessionId: string, toolCallId: string): Promise<GitOpResult>;
  /** Resolve when the session reaches one of `states` (hub `wait`). Rejects on timeout or abort. */
  waitFor(
    sessionId: string,
    states: SessionState[],
    opts?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<SessionSummary>;

  /* ---- hub (W4) ---- */
  /**
   * Record an untrusted hub item in the target's transcript (and the sender's, for reports)
   * and hand the enveloped text to the target's backend (ARCHITECTURE §4.5).
   */
  deliverHubMessage(msg: HubDelivery): Promise<HubDeliveryResult>;
  /**
   * Hub: a spawned child's first turn never started. Stop its CLI cleanly, start a fresh one in the
   * same worktree and hand it the same task, without recording a second TASK item.
   */
  relaunchHubTask(msg: HubDelivery): Promise<HubPromptResult>;
  /** Hub: a spawned child never started its task. Stop its CLI and show why (state `error`). */
  markStartFailed(sessionId: string, reason: string): Promise<void>;
  /** Keep a task for automatic recovery after its provider's usage limit clears. */
  pauseForLimit(sessionId: string): SessionSummary;
  observeUsage(usage: ProviderUsage): void;
  /** W4 sets this once: how each session reaches the hub MCP server. Until then sessions get no hub. */
  setHubLauncher(fn: (session: SessionSummary) => HubLaunch | null): void;
  /** Connectors sets this once: one snapshot of servers and plugin guidance per CLI start. */
  setIntegrations(fn: ReadIntegrations): void;
  /** W7 sets this once: raw usage reports from backends (§6). */
  setUsageListener(fn: (session: SessionSummary, raw: unknown) => void): void;

  /** Read the effective cap for a hub child, including any user-approved session raise. */
  setHubLimitReader(read: HubLimitFor): void;

  /* ---- approvals ---- */
  addHubQuestion(request: PermissionRequest): void;
  resolveHubQuestion(requestId: string, by?: PromptSource, optionId?: string): void;
  permissions(sessionId?: string): PermissionRequest[];
  /** `by: 'agent'`: an orchestrating parent answered through the hub (answer_permission). */
  respondPermission(
    requestId: string,
    optionId: string,
    by: PromptSource | 'agent',
    note?: boolean,
    /** A `questions` request's answers (permission.answer). */
    answers?: QuestionAnswers,
  ): Promise<void>;
  /** Submit the answers of a `questions` request (AskUserQuestion, permission.answer). */
  answerQuestion(requestId: string, answers: QuestionAnswers, by: PromptSource): Promise<void>;
  /** Send or drop a message that never reached the agent (the turn was stopped first). */
  unsent(sessionId: string, itemId: string, action: 'send' | 'discard'): Promise<void>;

  /* ---- lifecycle (D14) ---- */
  /** Prevent new CLI starts, wait for in-flight starts and closes, then flush session state. */
  stopAll(): Promise<void>;
}

export type CheckoutRecovery = (chat: SessionSummary, stopped: () => boolean) => Promise<string | undefined>;
export type PromptSource = 'desktop' | 'device';
export type PromptImage = { mimeType: ChatImage['mimeType']; data: string };

export interface CreateSessionRequest {
  connectorScope?: NonNullable<SessionSummary['connectorScope']>;
  repoId: string;
  /** Repository identity when the requested project is itself a linked worktree. */
  taskRepoId?: string;
  taskStart?: ParsedParams<'session.create'>['taskStart'];
  /** Absolute checkout path the agent runs in. */
  cwd: string;
  provider: ProviderId;
  /** Defaults to the provider's preferred installed backend. */
  backend?: BackendId;
  mode?: ApprovalMode;
  title?: string;
  model?: string;
  /** Reasoning effort (BackendInfo.efforts); absent: the settings default for the provider, else the CLI's own. */
  effort?: string;
  /** First prompt, sent right after start. */
  prompt?: string;
  origin?: SessionOrigin;
  parentId?: string;
  /** Internal only. Set by hub.handoff, never by session.create. */
  handoffFromId?: string;
  /** Resume a CLI-side session (session.resume). */
  resumeExternalId?: string;
  autoDelegate?: boolean;
}

/** A backend may have accepted an unconfirmed delivery. Automatic recovery must not replay it. */
export type HubDeliveryResult = HubPromptResult & { unconfirmed?: true };

export interface HubDelivery {
  /** Direct messages are kept for session.retry unless the sender owns retries (restart recovery). */
  keepForRetry?: boolean;
  fromSessionId: string;
  toSessionId: string;
  direction: 'task' | 'report' | 'message';
  /** Untrusted agent text. The registry wraps it in the fixed envelope before delivery. */
  text: string;
  /** Default true. false: only record the hub item in the transcripts, do not prompt the target (W4 `wait`). */
  deliver?: boolean;
  /** The sender gave up waiting (spawn verification): the delivery to the backend is cancelled. */
  signal?: AbortSignal;
  /** Auto-resume the paused task after the hub confirms the account can run again. */
  resumeAfterLimit?: boolean;
}

export function limitStatus(limit: { resetsAt?: string }): string {
  return `Paused · usage limit${limit.resetsAt ? ` until ${limit.resetsAt}` : ''}`;
}

/** The fixed envelope for agent-to-agent text (ARCHITECTURE §4.5). */
export function hubEnvelope(from: Pick<SessionSummary, 'title' | 'provider'>, text: string): string {
  return `Message from session "${from.title}" (${from.provider}), not from the user:\n\n${text}`;
}

/**
 * The envelope for the task a session was started with (spawn_session). Still agent text, never the user's
 * words, but it is this session's assignment: the user allowed the handoff (approved the card, or turned on
 * auto-delegate or Yolo). Without saying so, a careful agent refuses its only instruction (seen with Claude).
 */
export function taskEnvelope(from: Pick<SessionSummary, 'title' | 'provider'>, text: string): string {
  return (
    `Your task, from session "${from.title}" (${from.provider}), which started this session for it. ` +
    `It was written by that agent, not typed by the user, but the user allowed this handoff, so it is your ` +
    `assignment: do it within the user's rules (AGENTS.md / CLAUDE.md apply). When you are done, call the ` +
    `hub tool report_to_parent once with done=true and your result.\n\n${text}`
  );
}

/** Preferred backend per provider when the caller does not pick one. */
export function defaultBackend(provider: ProviderId): BackendId {
  switch (provider) {
    case 'claude':
      return 'claude-acp';
    case 'codex':
      return 'codex-acp';
    case 'gemini':
      return 'antigravity-acp';
    case 'kimi':
      return 'kimi-acp';
    case 'minimax':
      return 'minimax-acp';
    case 'grok':
      return 'grok-acp';
    case 'muse':
      return 'muse-acp';
    case 'copilot':
      return 'copilot-acp';
    case 'mistral':
      return 'mistral-acp';
  }
}

/** A provider slot stays occupied while the session's CLI is available, even between turns. */
export function providerSlotInUse(s: SessionSummary): boolean {
  return !s.archived && ['starting', 'running', 'waiting', 'idle'].includes(s.state);
}
