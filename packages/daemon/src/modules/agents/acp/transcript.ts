import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { FileChange, PlanEntry, ToolCall, ToolKind, ToolStatus } from '@aieditor/shared';
import { isWithin } from '../../../core/paths.ts';
import type { BackendSink } from '../backend.ts';
import { unifiedPatch } from '../editPatch.ts';
import type { AcpContentBlock, AcpSessionUpdate, AcpToolCallFields, AcpToolContent } from './types.ts';

const OUTPUT_TAIL = 64 * 1024;

const TOOL_KINDS: ReadonlySet<string> = new Set([
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'other',
]);

const STATUS: Record<string, ToolStatus> = {
  pending: 'pending',
  in_progress: 'running',
  completed: 'completed',
  failed: 'failed',
};

const textOf = (b: AcpContentBlock | null | undefined): string =>
  b && b.type === 'text' && typeof (b as { text?: unknown }).text === 'string'
    ? (b as { text: string }).text
    : '';

/**
 * Turns one ACP session's `session/update` stream into ChatItems + ToolCalls on a sink.
 * One instance per ACP session (the parent and each sub-agent child).
 */
export class Transcript {
  sink: BackendSink;
  sessionId: string;
  readonly cwd: string;
  #agentMsg: { id: string; at: string; text: string } | null = null;
  #thought: { id: string; at: string; text: string } | null = null;
  #plan: { id: string; at: string } | null = null;
  #tools = new Map<string, { itemId: string; at: string; call: ToolCall }>();

  constructor(sessionId: string, cwd: string, sink: BackendSink) {
    this.sessionId = sessionId;
    this.cwd = cwd;
    this.sink = sink;
  }

  /** Go on in another session (the user deleted this one), with the reply that is still coming in. */
  moveTo(sessionId: string, sink: BackendSink): void {
    this.sessionId = sessionId;
    this.sink = sink;
    this.#thought = null;
    this.#plan = null;
    this.#tools.clear();
    if (this.#agentMsg) sink.item('append', { kind: 'agent', ...this.#agentMsg, streaming: true });
  }

  /** End streaming items (turn ended or a user message arrives). */
  /** Set by the session between session/cancel and the end of the turn. */
  cancelling = false;

  endTurn(): void {
    this.cancelling = false;
    if (this.#agentMsg) {
      const m = this.#agentMsg;
      this.sink.item('replace', { kind: 'agent', id: m.id, at: m.at, text: m.text });
    }
    this.#agentMsg = null;
    this.#thought = null;
    for (const t of this.#tools.values()) {
      if (
        t.call.status === 'running' ||
        t.call.status === 'pending' ||
        t.call.status === 'awaiting-permission'
      ) {
        this.#updateTool(t.call.id, { status: 'cancelled', endedAt: new Date().toISOString() });
      }
    }
  }

  apply(u: AcpSessionUpdate): void {
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': {
        const text = textOf((u as { content: AcpContentBlock }).content);
        if (!text) return;
        this.#thought = null;
        if (!this.#agentMsg) {
          this.#agentMsg = { id: randomUUID(), at: new Date().toISOString(), text };
          this.sink.item('append', {
            kind: 'agent',
            id: this.#agentMsg.id,
            at: this.#agentMsg.at,
            text,
            streaming: true,
          });
        } else {
          this.#agentMsg.text += text;
          const m = this.#agentMsg;
          this.sink.item('replace', { kind: 'agent', id: m.id, at: m.at, text: m.text, streaming: true });
        }
        return;
      }
      case 'agent_thought_chunk': {
        const text = textOf((u as { content: AcpContentBlock }).content);
        if (!text) return;
        if (!this.#thought) {
          this.#thought = { id: randomUUID(), at: new Date().toISOString(), text };
          this.sink.item('append', { kind: 'thought', ...this.#thought });
        } else {
          this.#thought.text += text;
          this.sink.item('replace', { kind: 'thought', ...this.#thought });
        }
        return;
      }
      case 'user_message_chunk': {
        // Only during session/load replay: the registry appends live user prompts itself.
        const text = textOf((u as { content: AcpContentBlock }).content);
        if (!text) return;
        this.#closeStreams();
        this.sink.item('append', {
          kind: 'user',
          id: randomUUID(),
          at: new Date().toISOString(),
          text,
          source: 'desktop',
        });
        return;
      }
      case 'tool_call':
        this.#closeStreams();
        this.#toolCall(u as AcpToolCallFields, true);
        return;
      case 'tool_call_update':
        this.#toolCall(u as AcpToolCallFields, false);
        return;
      case 'plan': {
        const entries: PlanEntry[] = (
          (u as { entries?: Array<{ content: string; status?: string }> }).entries ?? []
        ).map((e) => ({
          content: String(e.content ?? ''),
          status: e.status === 'completed' || e.status === 'in_progress' ? e.status : 'pending',
        }));
        if (!this.#plan) {
          this.#closeStreams();
          this.#plan = { id: randomUUID(), at: new Date().toISOString() };
          this.sink.item('append', { kind: 'plan', ...this.#plan, entries });
        } else this.sink.item('replace', { kind: 'plan', ...this.#plan, entries });
        return;
      }
      default:
        return;
    }
  }

  /** Mark a tool call as waiting for the user (permission card is up). */
  awaitingPermission(toolCallId: string | undefined): void {
    if (toolCallId && this.#tools.has(toolCallId))
      this.#updateTool(toolCallId, { status: 'awaiting-permission' });
  }

  toolCall(id: string): ToolCall | undefined {
    return this.#tools.get(id)?.call;
  }

  /** Ensure a tool call exists (a permission request can name one we have not seen). */
  ensureTool(fields: AcpToolCallFields): void {
    if (!this.#tools.has(fields.toolCallId)) this.#toolCall(fields, true);
  }

  /** Change tool call fields from outside (revert marks changes non-revertible). */
  patchTool(id: string, patch: Partial<ToolCall>): void {
    if (this.#tools.has(id)) this.#updateTool(id, patch);
  }

  #closeStreams(): void {
    if (this.#agentMsg) {
      const m = this.#agentMsg;
      this.sink.item('replace', { kind: 'agent', id: m.id, at: m.at, text: m.text });
    }
    this.#agentMsg = null;
    this.#thought = null;
  }

  #toolCall(f: AcpToolCallFields, _isNew: boolean): void {
    const existing = this.#tools.get(f.toolCallId);
    if (!existing) {
      const now = new Date().toISOString();
      const call: ToolCall = {
        id: f.toolCallId,
        sessionId: this.sessionId,
        kind: mapKind(f),
        title: f.title || 'Tool call',
        status: STATUS[f.status ?? 'pending'] ?? 'pending',
        startedAt: now,
      };
      this.#applyFields(call, f);
      const itemId = `tool-${f.toolCallId}`;
      this.#tools.set(f.toolCallId, { itemId, at: now, call });
      this.sink.item('append', { kind: 'tool', id: itemId, at: now, toolCall: call });
      this.sink.toolCall(call);
      return;
    }
    const call = { ...existing.call };
    if (f.title) call.title = f.title;
    if (f.kind) call.kind = mapKind(f);
    if (f.status) {
      const next = STATUS[f.status] ?? call.status;
      // After the user pressed Stop, CLIs report the interrupted call as failed: it was cancelled.
      call.status = this.cancelling && next === 'failed' ? 'cancelled' : next;
    }
    this.#applyFields(call, f);
    if (call.status === 'completed' || call.status === 'failed') call.endedAt ??= new Date().toISOString();
    existing.call = call;
    this.sink.item('replace', { kind: 'tool', id: existing.itemId, at: existing.at, toolCall: call });
    this.sink.toolCall(call);
  }

  #updateTool(id: string, patch: Partial<ToolCall>): void {
    const t = this.#tools.get(id);
    if (!t) return;
    t.call = { ...t.call, ...patch };
    this.sink.item('replace', { kind: 'tool', id: t.itemId, at: t.at, toolCall: t.call });
    this.sink.toolCall(t.call);
  }

  #applyFields(call: ToolCall, f: AcpToolCallFields): void {
    if (f.locations) {
      call.locations = f.locations.map((l) => ({
        path: this.#rel(l.path),
        ...(typeof l.line === 'number' ? { line: l.line } : {}),
      }));
    }
    if (f.content) {
      const out: string[] = [];
      const changes: FileChange[] = [...(call.changes ?? [])];
      for (const c of f.content as AcpToolContent[]) {
        if (c.type === 'content') {
          const t = textOf((c as { content: AcpContentBlock }).content);
          if (t) out.push(t);
        } else if (c.type === 'diff') {
          const d = c as { path: string; oldText?: string | null; newText: string };
          const abs = path.isAbsolute(d.path) ? d.path : path.resolve(this.cwd, d.path);
          const rel = this.#rel(abs);
          const p = unifiedPatch(rel, d.oldText ?? null, d.newText ?? '');
          const inside = isWithin(this.cwd, abs);
          const change: FileChange = {
            path: rel,
            additions: p.additions,
            deletions: p.deletions,
            patch: p.patch,
            revertible: inside,
          };
          const idx = changes.findIndex((x) => x.path === rel);
          if (idx >= 0) changes[idx] = change;
          else changes.push(change);
        }
      }
      if (changes.length) call.changes = changes;
      if (out.length) {
        const text = out.join('\n');
        call.output = text.length > OUTPUT_TAIL ? text.slice(-OUTPUT_TAIL) : text;
      }
    }
    if (call.output === undefined && f.rawOutput && call.kind === 'execute') {
      const ro = f.rawOutput as { stdout?: unknown; output?: unknown };
      const t =
        typeof ro === 'string'
          ? ro
          : typeof ro.stdout === 'string'
            ? ro.stdout
            : typeof ro.output === 'string'
              ? ro.output
              : '';
      if (t) call.output = t.slice(-OUTPUT_TAIL);
    }
    const meta = f._meta as { childSessionId?: unknown } | undefined;
    if (meta && typeof meta.childSessionId === 'string') call.childSessionId = meta.childSessionId;
  }

  #rel(p: string): string {
    if (!path.isAbsolute(p)) return p;
    return isWithin(this.cwd, p) ? path.relative(this.cwd, p) || '.' : p;
  }
}

function mapKind(f: AcpToolCallFields): ToolKind {
  const k = f.kind ?? 'other';
  const title = (f.title ?? '').toLowerCase();
  if (k === 'other' && (title.startsWith('mcp__') || title.includes('hub'))) {
    // Presentation only: some agents report MCP tool names in the title of an `other` call.
    if (
      /(list_sessions|read_session|spawn_session|send_message|wait|report_to_parent|archive_session|stop_session)/.test(
        title,
      )
    )
      return 'hub';
  }
  if (k === 'switch_mode') return 'other';
  return TOOL_KINDS.has(k) ? (k as ToolKind) : 'other';
}
