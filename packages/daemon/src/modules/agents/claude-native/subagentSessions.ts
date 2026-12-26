import { randomUUID } from 'node:crypto';
import type { BackendSink } from '../backend.ts';
import type { HookPayload } from './hooks.ts';
import {
  parseSubagentLine,
  readSubagentMeta,
  type SubagentEntry,
  subagentDirFor,
  subagentFile,
  subagentTitle,
} from './subagent.ts';
import { modelAlias, TranscriptTail } from './transcript.ts';

interface Child {
  id: string;
  sink: BackendSink;
  /** Follows the sub-agent's own transcript file (subagent.ts); absent when its path is unknown. */
  tail?: TranscriptTail<SubagentEntry>;
  /** The final report shown from SubagentStop (text → item id) until the file's copy arrives. */
  fallbacks: Map<string, string>;
  /** Reply texts the file delivered, so SubagentStop's copy of the final report is not a duplicate. */
  seen: Set<string>;
  title: string;
  /** Started and not yet stopped: a restart now would kill it. */
  live: boolean;
  /** Claude announced it (SubagentStart), so a SubagentStop follows. Its web-fetch helper gets neither. */
  announced: boolean;
}

const now = () => new Date().toISOString();
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/**
 * Claude's sub-agents as child sessions, keyed by the hooks' `agent_id`: each gets its own sink and
 * follows its own transcript file; SubagentStop's final report fills in when the file lags behind.
 */
export class SubagentSessions {
  readonly #children = new Map<string, Child>();
  readonly #sink: BackendSink;

  constructor(sink: BackendSink) {
    this.#sink = sink;
  }

  has(agentId: string): boolean {
    return this.#children.has(agentId);
  }

  /** The child session a hook from this sub-agent belongs to. */
  child(agentId: string | undefined): { sink: BackendSink; sessionId: string } | undefined {
    const child = agentId ? this.#children.get(agentId) : undefined;
    return child ? { sink: child.sink, sessionId: child.id } : undefined;
  }

  /** Started and not yet stopped. */
  live(): { id: string; title: string }[] {
    return [...this.#children.values()].filter((c) => c.live);
  }

  /**
   * SubagentStart: a child session for `agentId`. `input` is the Agent / Task call that spawned it
   * (empty when none matched); `transcriptPath` the parent's transcript, next to which its file lives.
   */
  start(
    agentId: string,
    agentType: string | undefined,
    input: Record<string, unknown>,
    transcriptPath: string | null | undefined,
    announced = true,
  ): void {
    const known = this.#children.get(agentId);
    if (known) {
      known.announced ||= announced;
      this.#resume(agentId, known, transcriptPath);
      return;
    }
    const model = str(input.model);
    const title = subagentTitle({ ...pick(input), agentType });
    const childId = this.#sink.subSession(agentId, title, {
      ...(agentType ? { agentType } : {}),
      ...(model ? { model: modelAlias(model) } : {}),
      ...(str(input.effort) ? { effort: str(input.effort) as string } : {}),
    });
    const sink = this.#sink.childSink(childId);
    const child: Child = {
      id: childId,
      sink,
      fallbacks: new Map(),
      seen: new Set(),
      title,
      live: true,
      announced,
    };
    this.#children.set(agentId, child);
    // The sub-agent's own transcript: its task prompt, replies and thinking (tool cards come from hooks).
    if (transcriptPath) {
      child.tail = new TranscriptTail<SubagentEntry>((e) => this.#onEntry(child, e), 400, parseSubagentLine);
      child.tail.follow(subagentFile(subagentDirFor(transcriptPath), agentId));
    }
    sink.state('running');
    // No tool input matched: Claude's own meta.json (written at spawn) has the description and model.
    if (transcriptPath && !input.description && !input.prompt) {
      void readSubagentMeta(subagentDirFor(transcriptPath), agentId).then((m) => {
        if (!m) return;
        const metaTitle = m.description ? subagentTitle({ description: m.description }) : undefined;
        if (metaTitle) child.title = metaTitle;
        sink.info({
          ...(metaTitle ? { title: metaTitle } : {}),
          ...(m.model ? { model: modelAlias(m.model) } : {}),
        });
      });
    }
  }

  /**
   * A hook says this sub-agent is about to run a tool, so it is working: one we have not seen (the app
   * restarted since it began) gets its child session back, a finished one that its parent continued
   * (SendMessage: no new Agent call) runs again. True when that changed anything.
   */
  ensure(agentId: string, agentType: string | undefined, transcriptPath: string | null | undefined): boolean {
    const child = this.#children.get(agentId);
    if (child?.live) return false;
    this.start(agentId, agentType, {}, transcriptPath, false);
    return true;
  }

  /** A finished sub-agent works again: same child session, shown as running, its file followed again. */
  #resume(agentId: string, child: Child, transcriptPath: string | null | undefined): void {
    if (child.live) return;
    child.live = true;
    // The registry takes it out of the archive and marks it running (its sink ignores an archived session).
    this.#sink.subSession(agentId, child.title);
    child.sink.state('running');
    const file =
      child.tail?.path ?? (transcriptPath ? subagentFile(subagentDirFor(transcriptPath), agentId) : null);
    if (!file) return;
    // A stopped tail does not start again: a new one re-reads the file, and items keep their ids.
    child.tail = new TranscriptTail<SubagentEntry>((e) => this.#onEntry(child, e), 400, parseSubagentLine);
    child.tail.follow(file);
  }

  #onEntry(child: Child, e: SubagentEntry): void {
    if (e.kind === 'tool_use' || e.kind === 'tool_result') return;
    if (e.kind === 'run') {
      child.sink.info({
        ...(e.model ? { model: e.model } : {}),
        ...(e.effort ? { effort: e.effort } : {}),
      });
      return;
    }
    if (e.kind === 'user') {
      child.sink.item('append', { kind: 'user', id: e.id, at: e.at, text: e.text, source: 'desktop' });
      return;
    }
    const { model, ...item } = e;
    if (e.kind === 'thought') {
      child.sink.item('append', item);
      return;
    }
    if (!e.shortened) child.seen.add(e.text.trim());
    const shown = e.shortened ? undefined : child.fallbacks.get(e.text.trim());
    if (shown) {
      // Already shown from SubagentStop (the file lagged behind the hook): same reply, same item.
      child.fallbacks.delete(e.text.trim());
      child.sink.item('replace', { ...item, id: shown, ...(model ? { model: modelAlias(model) } : {}) });
      return;
    }
    child.sink.item('append', { ...item, ...(model ? { model: modelAlias(model) } : {}) });
  }

  /** SubagentStop: reads the rest of its file, then marks it done. False when the agent is unknown. */
  async stop(p: HookPayload): Promise<boolean> {
    const agentId = str(p.agent_id);
    const child = agentId ? this.#children.get(agentId) : undefined;
    if (!child) return false;
    const file = str(p.agent_transcript_path);
    if (file && child.tail?.path !== file) {
      child.tail ??= new TranscriptTail<SubagentEntry>(
        (e) => this.#onEntry(child, e),
        400,
        parseSubagentLine,
      );
      child.tail.follow(file);
    }
    await child.tail?.poll();
    child.tail?.stop();
    // The final report (what the parent's Task call returns): from the file when it had it, else from the hook.
    const last = str(p.last_assistant_message);
    if (last?.trim() && !child.seen.has(last.trim())) {
      const id = randomUUID();
      child.fallbacks.set(last.trim(), id);
      child.sink.item('append', { kind: 'agent', id, at: now(), text: last });
    }
    child.sink.state('done');
    child.live = false;
    return true;
  }

  /** Finished by another sign than its SubagentStop. False when it was not running. */
  async finish(agentId: string): Promise<boolean> {
    return this.#children.get(agentId)?.live ? this.stop({ agent_id: agentId }) : false;
  }

  /**
   * A turn ended and its Stop hook listed the tasks still running: the unannounced ones not among them are done.
   * Ask when the hook arrives: one that starts after it is not in that list either.
   */
  unlisted(p: HookPayload): string[] {
    if (!Array.isArray(p.background_tasks)) return [];
    const running = new Set(
      (p.background_tasks as ({ id?: unknown; status?: unknown } | null)[])
        .filter((t) => t?.status === 'running')
        .map((t) => t?.id),
    );
    return [...this.#children].filter(([id, c]) => !c.announced && !running.has(id)).map(([id]) => id);
  }

  /**
   * Ended without a SubagentStop: Claude Code fires none when a sub-agent is stopped (TaskStop, or by hand
   * in the terminal). False when it was not running.
   */
  end(agentId: string, how: 'stopped' | 'failed'): boolean {
    const child = this.#children.get(agentId);
    if (!child?.live) return false;
    child.live = false;
    const { tail } = child;
    // What it wrote last still belongs in its chat.
    void tail?.poll().finally(() => tail.stop());
    if (how === 'failed') child.sink.state('error', 'failed');
    else child.sink.state('stopped', 'stopped');
    return true;
  }

  /** Sub-agents a restart / exit is about to kill: stopped, not left "running", and the chat says so. */
  interrupt(cause: 'restart' | 'exit' | 'close'): void {
    const kids = [...this.#children.values()].filter((c) => c.live);
    if (!kids.length) return;
    const line =
      cause === 'restart' ? 'parent restarted' : cause === 'exit' ? 'parent exited' : 'parent closed';
    for (const c of kids) {
      c.live = false;
      c.tail?.stop();
      c.sink.state('stopped', `Interrupted (${line})`);
    }
    const by =
      cause === 'restart' ? 'a restart' : cause === 'exit' ? 'Claude exiting' : 'the session closing';
    const titles = kids.map((c) => c.title).join(', ');
    this.#sink.item('append', {
      kind: 'system',
      id: randomUUID(),
      at: now(),
      level: 'info',
      text: `${kids.length === 1 ? '1 sub-agent was' : `${kids.length} sub-agents were`} stopped by ${by}: ${titles}`,
    });
  }

  /** The session closed: no file is followed any more. */
  stopTails(): void {
    for (const c of this.#children.values()) c.tail?.stop();
  }
}

/** The task a finished TaskStop call stopped: a sub-agent's `agent_id`, or a background command's id. */
export function stoppedTask(p: HookPayload): string | undefined {
  if (p.tool_name !== 'TaskStop') return undefined;
  const id = (v: unknown) => str((v as { task_id?: unknown } | null | undefined)?.task_id);
  return id(p.tool_response) ?? id(p.tool_input);
}

/** The sub-agent whose report a returned Agent / Task call carries; not one only launched in the background. */
export function returnedAgent(p: HookPayload): string | undefined {
  if (p.tool_name !== 'Agent' && p.tool_name !== 'Task') return undefined;
  const res = p.tool_response as { status?: unknown; agentId?: unknown } | null | undefined;
  return res?.status === 'completed' ? str(res.agentId) : undefined;
}

/**
 * What a Stop hook says still goes on after the turn: background commands, monitors and scheduled prompts.
 * Sub-agents are left out: they are followed as sessions of their own. Older versions report nothing: 0.
 */
export function backgroundLeft(p: HookPayload): number {
  const list = (v: unknown) =>
    Array.isArray(v) ? (v as ({ type?: unknown; status?: unknown } | null)[]) : [];
  const tasks = list(p.background_tasks).filter((t) => t?.status === 'running' && t.type !== 'subagent');
  return tasks.length + list(p.session_crons).length;
}

const NOTIFICATION =
  /<task-notification>\s*<task-id>([^<]+)<\/task-id>(?:(?!<\/task-notification>)[\s\S])*?<status>(\w+)<\/status>/g;

/** The tasks a `<task-notification>` prompt reports as ended. */
export function endedTasks(prompt: string): { id: string; how: 'done' | 'stopped' | 'failed' }[] {
  const out: { id: string; how: 'done' | 'stopped' | 'failed' }[] = [];
  for (const [, id, status] of prompt.matchAll(NOTIFICATION)) {
    if (!id) continue;
    if (status === 'completed') out.push({ id, how: 'done' });
    else if (status === 'failed') out.push({ id, how: 'failed' });
    else if (status === 'killed' || status === 'stopped') out.push({ id, how: 'stopped' });
  }
  return out;
}

function pick(input: Record<string, unknown>): { description?: string; prompt?: string } {
  const description = str(input.description);
  const prompt = str(input.prompt);
  return { ...(description ? { description } : {}), ...(prompt ? { prompt } : {}) };
}
