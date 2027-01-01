import { randomUUID } from 'node:crypto';
import {
  APP_NAME,
  type AskQuestion,
  type PermissionKind,
  type PermissionOption,
  type QuestionAnswers,
  type SessionState,
  type ToolCall,
} from '@aieditor/shared';
import { RpcFailure } from '../../../core/errors.ts';
import type { BackendSink } from '../backend.ts';
import { DIALOG_TOOLS, type GateState } from './gate.ts';
import type { HookPayload } from './hooks.ts';
import { unsafeKill } from './killGuard.ts';
import {
  answersText,
  askQuestions,
  changesFromResponse,
  cleanAnswers,
  OPT_ALLOW,
  OPT_ALWAYS,
  OPT_DENY,
  permissionKind,
  permissionOptions,
  planFromTodos,
  QUESTION_OPTIONS,
  responseText,
  toolChanges,
  toolKey,
  toolKind,
  toolPath,
  toolTitle,
} from './tools.ts';

interface PendingPermission {
  key: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  suggestions: unknown[];
  /** The PreToolUse it belongs to: its PostToolUse withdraws the card even when the input changed (answers). */
  toolCallId: string | undefined;
  /** AskUserQuestion: answered with `answers` (permission.answer). */
  questions: AskQuestion[] | undefined;
  sink: BackendSink;
  resolve: (answer: unknown) => void;
}

/** What the tool hooks need from their session. */
export interface ToolHost {
  cwd: string;
  /** The main session's sink: permission cards and their withdrawal. */
  sink: BackendSink;
  gate: GateState;
  /** The sink (main or a sub-agent's) a hook from `agentId` belongs to. */
  sinkFor(agentId: string | undefined): { sink: BackendSink; sessionId: string };
  state(): SessionState;
  setState(state: SessionState, statusLine?: string): void;
  /** A dialog closed in the terminal: maybe the turn was interrupted too. */
  watchInterrupt(): void;
}

const now = () => new Date().toISOString();
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/**
 * Tool calls from PreToolUse → PostToolUse, and PermissionRequest hooks as approval cards whose
 * answer goes back as the hook reply (§4.3 rule 8). The terminal dialog stays live: whoever answers
 * first wins, and a terminal answer withdraws the card.
 */
export class ToolHooks {
  readonly #host: ToolHost;
  readonly #perms = new Map<string, PendingPermission>();
  /** PreToolUse key → tool_use_id, to link a PermissionRequest (which has no id) to its tool call. */
  readonly #preTools = new Map<string, string>();
  /** Which transcript (main or a sub-agent's) each open tool call belongs to. */
  readonly #callSinks = new Map<string, BackendSink>();
  readonly #calls = new Map<string, ToolCall>();
  /** The one plan item (TodoWrite), replaced on every call. */
  #planId: string | null = null;
  /** Agent / Task tool calls whose sub-agent has not started yet (SubagentStart follows PreToolUse in order). */
  readonly #agentCalls: { id: string; input: Record<string, unknown> }[] = [];

  constructor(host: ToolHost) {
    this.#host = host;
  }

  /** Approval cards waiting for an answer. */
  get openPermissions(): number {
    return this.#perms.size;
  }

  /** Open approval cards; not AskUserQuestion, whose answers only the user can give. */
  permissionIds(): string[] {
    return [...this.#perms].filter(([, p]) => !p.questions).map(([id]) => id);
  }

  /** The Agent / Task call a starting sub-agent of this type came from (its input), or `{}`. */
  takeAgentCall(agentType: string | undefined): Record<string, unknown> {
    const at = this.#agentCalls.findIndex(
      (c) => (str(c.input.subagent_type) ?? 'general-purpose') === (agentType ?? 'general-purpose'),
    );
    return at >= 0 ? (this.#agentCalls.splice(at, 1)[0]?.input ?? {}) : {};
  }

  preTool(p: HookPayload): unknown {
    const host = this.#host;
    const name = str(p.tool_name) ?? 'tool';
    const input = obj(p.tool_input);
    const id = str(p.tool_use_id) ?? randomUUID();
    const agentId = str(p.agent_id);
    const { sink, sessionId } = host.sinkFor(agentId);
    const fp = toolPath(input);
    const call: ToolCall = {
      id,
      sessionId,
      kind: toolKind(name),
      title: toolTitle(name, input, host.cwd, true),
      status: 'running',
      locations: fp ? [{ path: fp }] : undefined,
      changes: toolChanges(name, input, host.cwd),
      startedAt: now(),
    };
    this.#calls.set(id, call);
    if (name === 'Agent' || name === 'Task') this.#agentCalls.push({ id, input });
    this.#preTools.set(toolKey(agentId, name, input), id);
    if (DIALOG_TOOLS.has(name)) host.gate.dialogTools.set(id, name);
    this.#callSinks.set(id, sink);
    emitTool(sink, call);
    const plan = planFromTodos(name, input);
    if (plan && plan.length > 0 && !agentId) {
      const item = { kind: 'plan' as const, id: this.#planId ?? randomUUID(), at: now(), entries: plan };
      sink.item(this.#planId ? 'replace' : 'append', item);
      this.#planId = item.id;
    }
    if (!agentId) host.setState(this.#perms.size ? 'waiting' : 'running', toolTitle(name, input, host.cwd));
    const unsafe = name === 'Bash' ? unsafeKill(str(input.command) ?? '') : undefined;
    if (unsafe) {
      // Claude sends nothing more for a call a hook refused.
      this.postTool({ ...p, tool_use_id: id, error: unsafe }, true);
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: unsafe,
        },
      };
    }
    return {};
  }

  permission(p: HookPayload, signal: AbortSignal, autoAllow: boolean): Promise<unknown> | unknown {
    const host = this.#host;
    const name = str(p.tool_name) ?? 'tool';
    const input = obj(p.tool_input);
    const agentId = str(p.agent_id);
    // AskUserQuestion: a question card whose answers go back as `updatedInput.answers`. Input we can't
    // read stays with the terminal dialog. Never auto-allowed: only the user has the answers.
    const questions = name === 'AskUserQuestion' ? askQuestions(input) : undefined;
    if (name === 'AskUserQuestion' && !questions) return {};
    if (autoAllow && !questions) {
      const decision: Record<string, unknown> = { behavior: 'allow' };
      if (DIALOG_TOOLS.has(name)) decision.updatedInput = input;
      return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
    }
    const key = toolKey(agentId, name, input);
    const toolCallId = this.#preTools.get(key);
    const suggestions = Array.isArray(p.permission_suggestions) ? p.permission_suggestions : [];
    const id = randomUUID();
    const cwd = str(p.cwd) ?? host.cwd;
    const fp = toolPath(input);
    const kind: PermissionKind = questions ? 'question' : permissionKind(name, input, host.cwd);
    const title = questions
      ? questions.length === 1
        ? (questions[0] as AskQuestion).question
        : `Claude has ${questions.length} questions`
      : name === 'ExitPlanMode'
        ? 'Approve Claude’s plan?'
        : kind === 'shell'
          ? 'Allow this command?'
          : kind === 'network'
            ? 'Allow network access?'
            : kind === 'outside-repo'
              ? 'Allow access outside the repo?'
              : `Allow ${toolTitle(name, input, host.cwd)}?`;
    const call = toolCallId ? this.#calls.get(toolCallId) : undefined;
    const target = host.sinkFor(agentId);
    if (call) {
      call.status = 'awaiting-permission';
      emitTool(target.sink, { ...call });
    }
    return new Promise((resolve) => {
      const entry: PendingPermission = {
        key,
        toolName: name,
        toolInput: input,
        suggestions,
        toolCallId,
        questions,
        sink: target.sink,
        resolve,
      };
      this.#perms.set(id, entry);
      host.gate.permissions.add(id);
      signal.addEventListener('abort', () => {
        // Claude closed the request: the terminal answered No/Esc, or the hook timed out.
        if (this.#perms.get(id) !== entry) return;
        if (toolCallId) host.gate.hookClosed(toolCallId);
        this.#gone(id, 'answered-elsewhere');
        resolve({});
        host.watchInterrupt();
      });
      const options: PermissionOption[] = questions
        ? QUESTION_OPTIONS
        : permissionOptions(suggestions.length > 0);
      host.sink.permission({
        id,
        toolCallId,
        agentId,
        title,
        kind,
        detail: {
          command: str(input.command),
          cwd,
          url: str(input.url),
          paths: fp ? [fp] : undefined,
          tool: name,
        },
        options,
        ...(questions ? { questions } : {}),
        source: 'claude-hook',
        createdAt: now(),
      });
      host.setState('waiting', 'needs you');
    });
  }

  postTool(p: HookPayload, failed: boolean): unknown {
    const host = this.#host;
    const name = str(p.tool_name) ?? 'tool';
    const input = obj(p.tool_input);
    const agentId = str(p.agent_id);
    const key = toolKey(agentId, name, input);
    const useId = str(p.tool_use_id);
    // Terminal said Yes: the hook is not cancelled and its late answer is ignored (research §1).
    // The id matters for AskUserQuestion: its PostToolUse input carries the answers too.
    for (const [id, perm] of this.#perms) {
      if (perm.key === key || (useId && perm.toolCallId === useId)) {
        this.#gone(id, 'answered-elsewhere');
        perm.resolve({});
        break;
      }
    }
    const id = str(p.tool_use_id) ?? this.#preTools.get(key);
    this.#preTools.delete(key);
    if (id) host.gate.finishDialog(id);
    const call = id ? this.#calls.get(id) : undefined;
    if (call) {
      this.#calls.delete(call.id);
      this.#callSinks.delete(call.id);
      const done: ToolCall = {
        ...call,
        status: failed ? (p.is_interrupt === true ? 'cancelled' : 'failed') : 'completed',
        output: failed
          ? (str(p.error) ?? call.output)
          : ((name === 'AskUserQuestion' ? answersText(input, p.tool_response) : undefined) ??
            responseText(p.tool_response) ??
            call.output),
        endedAt: now(),
      };
      const changes = failed ? undefined : changesFromResponse(name, input, p.tool_response, host.cwd);
      if (changes) done.changes = changes;
      emitTool(host.sinkFor(agentId).sink, done);
    }
    if (!agentId && this.#perms.size === 0 && host.state() === 'waiting')
      host.setState('running', 'thinking');
    return {};
  }

  /**
   * An answer from the app or phone, sent back as the PermissionRequest hook's reply. An
   * AskUserQuestion allow needs `answers`: they go to Claude as `updatedInput.answers` (question
   * text → label(s) or own text; Claude Code's own format, checked against claude 2.1).
   */
  respond(requestId: string, optionId: string, answers?: QuestionAnswers): void {
    const p = this.#perms.get(requestId);
    if (!p) throw new RpcFailure('conflict', 'Already answered in Claude’s terminal');
    let decision: Record<string, unknown>;
    if (p.questions && optionId === OPT_ALLOW) {
      const clean = answers && cleanAnswers(p.questions, answers);
      if (!clean) throw new RpcFailure('bad_request', 'Answer the questions first');
      decision = { behavior: 'allow', updatedInput: { ...p.toolInput, answers: clean } };
    } else if (p.questions && optionId === OPT_DENY) {
      decision = {
        behavior: 'deny',
        message: `The user skipped these questions in ${APP_NAME} without answering. Go on with your best judgement, or ask in plain text if you are blocked.`,
      };
    } else if (p.questions) {
      throw new RpcFailure('bad_request', 'Unknown option');
    } else if (optionId === OPT_ALLOW || optionId === OPT_ALWAYS) {
      decision = { behavior: 'allow' };
      // ExitPlanMode / AskUserQuestion only count as allowed with updatedInput (research §1).
      if (DIALOG_TOOLS.has(p.toolName)) decision.updatedInput = p.toolInput;
      if (optionId === OPT_ALWAYS && p.suggestions.length) {
        // Session only: "always" must never be written to the user's settings files (D34).
        decision.updatedPermissions = p.suggestions.map((s) => ({ ...obj(s), destination: 'session' }));
      }
    } else if (optionId === OPT_DENY) {
      decision = { behavior: 'deny', message: `Denied from ${APP_NAME}` };
    } else {
      throw new RpcFailure('bad_request', 'Unknown option');
    }
    this.#perms.delete(requestId);
    this.#host.gate.permissions.delete(requestId);
    p.resolve({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });
    if (this.#perms.size === 0) this.#host.setState('running');
  }

  /** The turn was interrupted: every open tool call is cancelled. */
  cancelOpenCalls(): void {
    for (const call of this.#calls.values()) {
      const sink = this.#callSinks.get(call.id) ?? this.#host.sink;
      emitTool(sink, { ...call, status: 'cancelled', endedAt: now() });
    }
    this.#calls.clear();
    this.#agentCalls.length = 0;
    this.#callSinks.clear();
  }

  /** A sub-agent ended in the middle of its work: its open calls are cancelled, its approval cards withdrawn. */
  endAgent(agentId: string): void {
    const { sink, sessionId } = this.#host.sinkFor(agentId);
    for (const [id, perm] of [...this.#perms]) {
      if (perm.sink !== sink) continue;
      this.#gone(id, 'cancelled');
      perm.resolve({});
    }
    for (const call of [...this.#calls.values()]) {
      if (call.sessionId !== sessionId) continue;
      this.#host.gate.finishDialog(call.id);
      this.#calls.delete(call.id);
      this.#callSinks.delete(call.id);
      emitTool(sink, { ...call, status: 'cancelled', endedAt: now() });
    }
  }

  /** A turn ended: stale approval cards are withdrawn, and no PreToolUse is waiting for its approval. */
  endTurn(): void {
    this.failPending('cancelled');
    this.#preTools.clear();
  }

  failPending(outcome: 'answered-elsewhere' | 'cancelled'): void {
    for (const [id, perm] of [...this.#perms]) {
      this.#gone(id, outcome);
      perm.resolve({});
    }
  }

  #gone(id: string, outcome: 'answered-elsewhere' | 'cancelled'): void {
    this.#perms.delete(id);
    this.#host.gate.permissions.delete(id);
    this.#host.sink.permissionGone(id, outcome);
    if (this.#perms.size === 0 && this.#host.state() === 'waiting')
      this.#host.setState('running', 'thinking');
  }
}

/** The registry only relays `toolCall` as an event; the transcript item is the backend's job (as in ACP). */
function emitTool(sink: BackendSink, call: ToolCall): void {
  sink.toolCall(call);
  sink.item('append', { kind: 'tool', id: `tool:${call.id}`, at: call.startedAt, toolCall: call });
}
