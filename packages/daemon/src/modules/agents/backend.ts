import type {
  AgentBackendInfo,
  ApprovalMode,
  BackendId,
  ChatItem,
  ExternalSession,
  ModelOption,
  ModeMapping,
  PendingRelaunch,
  PermissionRequest,
  QuestionAnswers,
  SessionState,
  ToolCall,
  WhileWorking,
} from '@aieditor/shared';

/**
 * The contract between the session registry (modules/sessions, W2) and each agent backend:
 * ACP (agents/acp, W2) and Claude native PTY + hooks (agents/claude-native, W3).
 * The registry owns ids, persistence, events and the approval queue; a backend only
 * translates between one CLI and these callbacks. No backend runs an agent loop of its own.
 */
export interface AgentBackend {
  readonly id: BackendId;
  /** App-mode mappings known without launching the CLI (used to validate session.create synchronously). */
  readonly modes: ModeMapping[];
  /** Detect the CLI, its version and login state. Must not trigger a login. */
  probe(): Promise<AgentBackendInfo>;
  start(opts: BackendStartOptions, sink: BackendSink): Promise<BackendSession>;
  /** Past sessions of this CLI for the repo, for "Resume a past CLI session". */
  listExternal?(cwd: string): Promise<ExternalSession[]>;
  /**
   * Erase this CLI's own record of these conversations for good (session.delete); `agents` are ids of its
   * sub-agents, erased where the CLI keeps them apart. Returns those it still has, of both (a sub-agent whose
   * conversation went too is gone with it). Absent: it can't.
   */
  deleteExternal?(ids: string[], agents: string[]): Promise<string[]>;
  /**
   * The models this CLI offers (agents.models). May start the CLI once in a scratch folder; null when it
   * can't tell (not installed, signed out). Without it the registry shows no list (Claude native: aliases).
   */
  models?(): Promise<ModelOption[] | null>;
  /** Its sessions can switch model mid-session (BackendSession.setModel). */
  readonly modelSwitch?: boolean;
  /**
   * Reasoning-effort levels this CLI takes, when known: a static table (Claude native `--effort`) or what a
   * probe / session saw the agent advertise (ACP `thought_level`). Undefined: no effort choice known.
   */
  effortInfo?(): EffortInfo | undefined;
  /** Remote MCP transports advertised by the last negotiated session, if known. */
  remoteMcpSupport?(): { http: boolean; sse: boolean } | undefined;
  /** Its sessions can switch effort mid-session (BackendSession.setEffort). */
  readonly effortSwitch?: boolean;
}

export interface EffortInfo {
  /** Lowest first. */
  efforts: string[];
  /** The CLI's own default level, when it says so. */
  default?: string;
  /** From a table we wrote, not from the CLI. */
  unverified?: boolean;
}

/**
 * How to launch a CLI. Produced only by `resolveLaunch(backendId)` in `agents/launch.ts` (W0):
 * the real CLI (settings override, else PATH) or, with mock agents on, `node <mock-agent> …`.
 * Backends never build a command line for the CLI themselves, so mock and real share all other code.
 */
export interface LaunchSpec {
  command: string;
  args: string[];
  /** Extra env for the child, merged over BackendStartOptions.env. */
  env?: Record<string, string>;
  /** `env` carries the API key the user saved for this CLI. */
  keyed?: boolean;
  /** True when this is the mock agent (dev/QA only). agents.list then shows plan 'Mock'. */
  mock: boolean;
}

/** Why a prompt failed, attached as `failure` to the error a backend's `prompt` rejects with (the failure screens). */
export interface ErrorClass {
  code: 'auth-expired' | 'rate-limited' | 'limit' | 'agent-error';
  retryAfterSec?: number;
  /** ISO time the used-up window resets, when the agent says (usage limit). */
  resetsAt?: string;
}

export interface HubLaunch {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** One MCP server the user connected in the app (the connectors module), with its stored values, for a launch. */
export type McpServerLaunch =
  | { name: string; transport: 'stdio'; command: string; args: string[]; env: Record<string, string> }
  | { name: string; transport: 'http' | 'sse'; url: string; headers: Record<string, string> };

export interface BackendStartOptions {
  /** Our session id (registry-owned, stable across restarts). */
  sessionId: string;
  cwd: string;
  mode: ApprovalMode;
  model?: string;
  /** Reasoning effort at launch (BackendInfo.efforts); absent: the CLI's own default. */
  effort?: string;
  /** Resume this CLI-side session instead of starting a new one. */
  resumeExternalId?: string;
  /** With resumeExternalId: replay the CLI's history into the transcript (resuming a past CLI session). */
  replayHistory?: boolean;
  /**
   * Hub MCP server launch spec (stdio shim for ACP, --mcp-config for native), from W4's hub
   * launcher. Null until W4 lands or when the hub is unavailable for this session.
   */
  hub: HubLaunch | null;
  /** The user's enabled connectors: every backend hands them to its CLI next to the hub. */
  mcpServers?: McpServerLaunch[];
  /** Environment for the child; CLAUDE* vars are already stripped (native-mode research). */
  env: Record<string, string>;
}

/** An image attached to a prompt: base64 for ACP, the saved file's absolute path for the Claude TUI. */
export interface PromptImage {
  mimeType: string;
  data: string;
  path: string;
}

/** How a switch that restarts the CLI was asked for (a backend that restarts waits for its sub-agents unless `force`). */
export interface RelaunchOpts {
  /** Restart now even if that stops running sub-agents. */
  force?: boolean;
  /** The RPC that asked, for the relaunch log. */
  source?: { method: string; role: string };
}

/**
 * Whether a Connect phone's prompt may still go to the CLI, asked again each time it is about to. `full`: that phone
 * may do what any paired device may, so none of the rules for limited access apply to the prompt.
 */
export type PromptAuthority = () => boolean | 'full';

export interface PromptHooks {
  /** Claim notes and first-message guidance only once the startup gate opens for this message. */
  startupPrefix?: () => string;
  /** Recheck a remote sender's authority before a queued turn can affect the CLI. */
  canDeliver?: PromptAuthority;
  onStart?: () => void;
  images?: PromptImage[];
  /** A user message, identified so its queued status can offer Send now. */
  itemId?: string;
  whileWorking?: WhileWorking;
}

export interface BackendSession {
  /** The approval mode confirmed on this handle. Missing or uncertain modes cannot accept Connect prompts. */
  readonly verifiedMode?: ApprovalMode | undefined;
  readonly externalId?: string;
  /** The CLI's process id while it runs: the memory guard adds up its process tree. */
  readonly pid?: number;
  isAlive?(): boolean;
  /** False while closing the CLI would lose something only it holds (text typed in its terminal). */
  canSleep?(): Promise<boolean>;
  /**
   * Send a prompt. A backend that queues prompts behind a running turn calls `hooks.onStart` when this
   * one actually goes to the CLI (the chat then drops its "Queued" label); otherwise settling counts.
   */
  prompt(text: string, from: 'desktop' | 'device', hooks?: PromptHooks): Promise<void>;
  /** Advance the existing queue in order, if the active turn can be safely interrupted. */
  sendNow?(itemId: string): void;
  /** A cancellable startup queue defers its prefix until just before the first paste. */
  readonly awaitingStartup?: boolean;
  /** Remove a single message still held before CLI startup, never one already handed over. */
  discardStartupPrompt?(itemId: string): boolean;
  /** How the backend normally queues this message. */
  queueUntil?(text: string): 'step' | 'turn';
  cancel(): Promise<void>;
  setMode(mode: ApprovalMode, opts?: RelaunchOpts): Promise<void>;
  /** Switch model mid-session (session.setModel). Absent: the model is fixed for the session. */
  setModel?(model: string, opts?: RelaunchOpts): Promise<void>;
  /** Switch reasoning effort mid-session (session.setEffort). Absent: fixed for the session. */
  setEffort?(effort: string, opts?: RelaunchOpts): Promise<void>;
  /** Answer a permission request this backend raised; `answers` for a `questions` request (AskUserQuestion). */
  respond(requestId: string, optionId: string, answers?: QuestionAnswers): Promise<void>;
  /** Cancel one of the CLI's own sub-agents, if the CLI allows it (ACP subagent `cancel`). */
  cancelChild?(childExternalId: string): boolean;
  /** The CLI answers this prompt beside the running turn, without notes or a queue (Claude native `/btw`). */
  isSideQuestion?(text: string): boolean;
  /** Deliver an untrusted hub message (native: asyncRewake hook, never the keyboard). */
  deliverHubMessage(text: string, fromSessionId: string, signal?: AbortSignal): Promise<void>;
  close(): Promise<void>;
}

/** Callbacks a backend uses to report what the CLI is doing. */
export interface BackendSink {
  state(state: SessionState, statusLine?: string): void;
  item(op: 'append' | 'replace', item: ChatItem): void;
  toolCall(call: ToolCall): void;
  /** Current user-authorized mode, including changes since launch. */
  isYolo?(): boolean;
  permission(request: Omit<PermissionRequest, 'sessionId'>): void;
  permissionGone(requestId: string, outcome: 'answered-elsewhere' | 'cancelled'): void;
  /**
   * A nested sub-agent session the CLI started itself (D5a; Claude + Codex only).
   * Returns the registry id of the child. The child's own updates arrive through
   * `childSink(childId)` so they land in the child's transcript.
   * A known child is set to work again, out of the archive if needed. With `named` the CLI only named it: a
   * known child stays as it is, a new one starts as done.
   */
  subSession(
    childExternalId: string,
    title: string,
    extra?: { agentType?: string; model?: string; effort?: string; named?: boolean },
  ): string;
  /** Sink for a child created by `subSession`. */
  childSink(childSessionId: string): BackendSink;
  externalId(id: string): void;
  /**
   * The CLI renamed the session (ACP session_info_update) or switched its own mode (current_mode_update,
   * e.g. after plan approval). The registry keeps a title the user typed.
   */
  info(patch: {
    title?: string;
    mode?: ApprovalMode;
    model?: string;
    models?: ModelOption[];
    /** Effort the CLI runs on, and the levels it offers (ACP config option). */
    effort?: string;
    efforts?: string[];
    /** What goes on after the turn (`SessionSummary.background` and `lingering`). */
    background?: number;
    lingering?: number;
    /** A repeating schedule started this turn (`SessionSummary.scheduled`). */
    scheduled?: boolean;
    /** A queued restart (null: none any more). */
    pendingRelaunch?: PendingRelaunch | null;
  }): void;
  usage(raw: unknown): void;
  exited(code: number | null, error?: string, reason?: 'trust-declined'): void;
}
