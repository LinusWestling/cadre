import type { BackendId, ProviderId } from './agents.ts';

/** Permission requests from ACP `session/request_permission`, Claude `PermissionRequest` hooks, or hub spawns. */
export type PermissionKind =
  | 'shell'
  | 'network'
  | 'outside-repo'
  | 'edit'
  | 'mcp'
  | 'spawn'
  /** Claude's AskUserQuestion: `questions` is set, answered with `permission.answer`. */
  | 'question'
  | 'other';

export interface PermissionOption {
  id: string;
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';
  label: string;
}

/** One choice of an AskUserQuestion question. */
export interface AskQuestionOption {
  label: string;
  description?: string;
}

/**
 * One question of Claude Code's AskUserQuestion tool (1-4 per call). The CLI adds a free-text
 * "Other" choice itself; it is not in `options`.
 */
export interface AskQuestion {
  question: string;
  /** Short chip label (max ~12 chars), e.g. "Auth method". */
  header?: string;
  options: AskQuestionOption[];
  multiSelect: boolean;
}

/**
 * Answers to an AskUserQuestion request, keyed by the full question text. Single select: the chosen
 * label or the user's own text; multi-select: the labels (and own text) joined with ", " (Claude Code's format).
 */
export type QuestionAnswers = Record<string, string>;

export type HubLimit = 'perParent' | 'globalSubagents' | 'tree' | `provider:${ProviderId}`;
export const MAX_SESSION_LIMIT = 20;

export interface SessionLimitOverride {
  sessionId: string;
  limit: HubLimit;
  value: number;
}

export interface LimitRaiseQuestion {
  limit: HubLimit;
  current: number;
  reason: string;
  suggested?: number;
  provider: ProviderId;
}

export interface PermissionRequest {
  id: string;
  sessionId: string;
  toolCallId?: string;
  /** Claude sub-agent id when a sub-agent asked (hook `agent_id`). */
  agentId?: string;
  title: string;
  kind: PermissionKind;
  detail: { command?: string; cwd?: string; url?: string; paths?: string[]; tool?: string };
  options: PermissionOption[];
  /** AskUserQuestion (kind `question`): the questions to answer. Submit with `permission.answer`; a reject option skips them. */
  questions?: AskQuestion[];
  /** A hub question that only the authenticated limit-response RPC can answer. */
  limitRaise?: LimitRaiseQuestion;
  source: 'acp' | 'claude-hook' | 'hub';
  createdAt: string;
}

export interface PermissionResolution {
  requestId: string;
  sessionId: string;
  /** `answered-elsewhere`: the terminal or the CLI itself answered first (native mode race). */
  outcome: 'selected' | 'cancelled' | 'answered-elsewhere' | 'expired';
  optionId?: string;
  by: 'desktop' | 'device' | 'terminal' | 'agent' | 'daemon';
}

/** Hub spawn request (D23, D24). Approval is enforced in the daemon, never by agent prompts. */
export interface SpawnRequest {
  id: string;
  parentSessionId: string;
  provider: ProviderId;
  /** Backend the agent asked for (e.g. claude-acp, gemini-cli-acp); absent: the provider's preferred installed one. */
  backend?: BackendId;
  model?: string;
  effort?: string;
  title: string;
  /** Task text written by the parent agent: untrusted. */
  task: string;
  worktree: 'new' | 'parent';
  depth: number;
  /** Whether auto-delegate may approve it (false for Kimi, D33, or over limits). */
  autoApprovable: boolean;
  /** Why it needs a human, e.g. "Kimi membership: interactive use only". */
  reason?: string;
  createdAt: string;
  /* ---- card details (W4, additive) ---- */
  /** `queued`: the user chose "Queue until one finishes"; it starts when a child slot frees up. */
  state?: 'pending' | 'queued';
  parentTitle?: string;
  parentProvider?: ProviderId;
  /** Parent's auto-delegate at request time (the card shows "auto-delegate on"). */
  parentAutoDelegate?: boolean;
  /** Branch the new worktree would get, and the branch it starts from: `wt/verify-curve ← feat/tide-chart`. */
  worktreeBranch?: string;
  /** The parent works in a plain folder: there are no worktrees, the child works in that folder too. */
  inFolder?: boolean;
  baseBranch?: string | null;
  /** Parent's running children at request time, and the limits in force. */
  runningChildren?: number;
  maxRunningChildren?: number;
  maxDepth?: number;
  /** Running hub sessions under the same top-level session at request time, and that limit. */
  treeRunning?: number;
  maxRunningTotal?: number;
  /** True when the running-children limit stopped auto-delegate (ag-auto limit card). */
  limitReached?: boolean;
  hardLimit?: boolean;
}

export interface SpawnResolution {
  requestId: string;
  approved: boolean;
  childSessionId?: string;
  by: 'desktop' | 'device' | 'auto-delegate';
  /** The user's note on a deny, passed back to the parent agent. */
  note?: string;
}

export interface HubMessage {
  id: string;
  fromSessionId: string;
  toSessionId: string;
  kind: 'task' | 'message' | 'report';
  text: string;
  at: string;
}

/**
 * Ceilings for the hub; settings may lower them. `maxRunningChildren` is per parent session,
 * `maxRunningTotal` counts every running hub session under one top-level session (all depths).
 */
export const HUB_LIMITS = {
  maxDepth: 2,
  maxRunningChildren: 10,
  maxRunningTotal: 20,
  maxActive: 100,
} as const;
