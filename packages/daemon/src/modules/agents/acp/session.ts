import { type ApprovalMode, HARNESSES, type SessionState } from '@aieditor/shared';
import { RpcFailure } from '../../../core/errors.ts';
import type { Logger } from '../../../core/log.ts';
import type {
  BackendSession,
  BackendSink,
  BackendStartOptions,
  PromptAuthority,
  PromptHooks,
  PromptImage,
  RelaunchOpts,
} from '../backend.ts';
import type { AcpBackend } from './backend.ts';
import { SessionConfig } from './config.ts';
import { classify, reportHubTurnFailure } from './errors.ts';
import { sys } from './items.ts';
import { JsonRpcError } from './jsonrpc.ts';
import { acpMcpServers } from './mcpServers.ts';
import { AcpPermissions } from './permissions.ts';
import { type AgentProcess, withTimeout } from './process.ts';
import { Transcript } from './transcript.ts';
import type {
  AcpAuthStatus,
  AcpConfigOption,
  AcpInitializeResult,
  AcpPermissionParams,
  AcpSessionSetup,
  AcpSessionUpdate,
} from './types.ts';

type Turn = {
  canDeliver?: PromptAuthority;
  signal?: AbortSignal;
  confirm?: () => void;
  text: string;
  images?: PromptImage[];
  resolve: () => void;
  reject: (e: unknown) => void;
  onStart?: () => void;
  waitForTurn?: boolean;
  itemId?: string;
  interrupt?: boolean;
};

/** One live ACP session: the parent plus any sub-agent children the CLI starts. */
interface RateMeta {
  status?: number | string;
  retryAfterSec?: number;
  attempt?: number;
  maxAttempts?: number;
}

export class UnavailableResumeModel extends Error {}

export class AcpSession implements BackendSession {
  #backend: AcpBackend;
  #proc: AgentProcess;
  #opts: BackendStartOptions;
  #sink: BackendSink;
  #log: Logger;
  #acpId = '';
  #init: AcpInitializeResult | null = null;
  #root!: Transcript;
  /** ACP session id → transcript (root + children). */
  #byAcp = new Map<string, Transcript>();
  #childCancel = new Set<string>();
  /** Sub-agents not known to work: they ended, or the CLI only named them (after a resume). */
  readonly #childEnded = new Set<string>();
  /** Sub-agents unloaded while they worked: a result can still follow. */
  readonly #childLost = new Set<string>();
  #permissions = new AcpPermissions();
  #config: SessionConfig;
  #queue: Turn[] = [];
  #busy = false;
  #promptActive = false;
  #confirmHub?: () => void;
  #steering = false;
  #supportsSteering = false;
  #cancelCount = 0;
  #interrupting = false;
  #compacting = false;
  /** Collecting the reply of a quiet usage command (HarnessSpec.usageCommand); null otherwise. */
  #usageReply: string | null = null;
  /** Replaying history: skip a past usage command and its reply. */
  #skipUsageReply = false;
  #closing = false;
  #replaying = false;
  /** auth/status_update said "unauthenticated" during the current turn. */
  #authLost = false;

  constructor(
    backend: AcpBackend,
    proc: AgentProcess,
    opts: BackendStartOptions,
    sink: BackendSink,
    log: Logger,
  ) {
    this.#backend = backend;
    this.#proc = proc;
    this.#opts = opts;
    this.#sink = sink;
    this.#log = log;
    this.#config = new SessionConfig(backend, proc.peer, sink, () => this.#acpId);
  }

  get externalId(): string {
    return this.#acpId;
  }

  isAlive(): boolean {
    return !this.#closing && this.#proc.running && !this.#proc.peer.closed;
  }

  get pid(): number | undefined {
    return this.#proc.child.pid;
  }

  get verifiedMode(): ApprovalMode | undefined {
    return this.isAlive() && this.#init?.protocolVersion === 1 ? this.#config.verifiedMode : undefined;
  }

  /** Advertised native mode ids (modes or mode config option), for the registry's checks. */
  get advertisedModes(): string[] {
    return this.#config.modes;
  }

  async open(initParams: object, timeoutMs: number, resumeModel?: string): Promise<void> {
    const peer = this.#proc.peer;
    peer.onNotification((m, p) => this.#onNotification(m, p));
    peer.onRequest((m, p) => this.#onRequest(m, p));
    void this.#proc.exited.then(() => this.#onExit());

    this.#init = await withTimeout(
      peer.request<AcpInitializeResult>('initialize', initParams),
      timeoutMs,
      'initialize',
    );
    this.#supportsSteering =
      this.#backend.id === 'codex-acp' && this.#init._meta?.steering?.supported === true;
    if (this.#init.protocolVersion !== 1)
      this.#log.warn('agent negotiated another ACP version', { v: this.#init.protocolVersion });

    const caps = this.#init.agentCapabilities;
    this.#backend.noteMcpCapabilities(caps?.mcpCapabilities);
    const { servers: mcpServers, skipped } = acpMcpServers(
      this.#opts.hub,
      this.#opts.mcpServers,
      caps?.mcpCapabilities,
    );
    if (skipped.length)
      this.#sink.item(
        'append',
        sys(
          'warn',
          `This agent cannot use ${skipped.map((x) => `${x.name} (${x.transport})`).join(', ')}: it does not connect to MCP servers of that kind.`,
          'connector-skipped',
        ),
      );
    // The peer reads a whole chunk before our await resumes. Keep notifications following
    // the reply separate from load history, including when that history is muted.
    const afterSetup: Array<[string, unknown]> = [];
    const openSession = (method: string, params: object) =>
      peer.request<AcpSessionSetup>(method, params, () => {
        peer.onNotification((m, p) => afterSetup.push([m, p]));
      });
    let setup: AcpSessionSetup;
    const resumeId = this.#opts.resumeExternalId;
    if (resumeId) {
      this.#acpId = resumeId;
      this.#root = this.#transcript(resumeId, this.#opts.sessionId, this.#sink);
      const params = { sessionId: resumeId, cwd: this.#opts.cwd, mcpServers };
      // Keep updates from a tentative open until we know this process can use the configured model.
      const updates: Array<[string, unknown]> = [];
      if (resumeModel) {
        peer.onNotification((method, params) => {
          if (method !== 'session/update' || this.#byAcp.has(resumeId)) updates.push([method, params]);
        });
      }
      if (this.#opts.replayHistory && caps?.loadSession) {
        this.#replaying = true;
        setup = await openSession('session/load', params);
      } else if (caps?.sessionCapabilities?.resume) {
        setup = await openSession('session/resume', params);
      } else if (caps?.loadSession) {
        // Load replays history we already have: swallow the replay.
        this.#replaying = true;
        const mute = this.#root;
        this.#byAcp.delete(resumeId);
        setup = await openSession('session/load', params);
        this.#byAcp.set(resumeId, mute);
      } else {
        throw new RpcFailure('unsupported', 'this CLI cannot resume sessions');
      }
      // Codex includes the configured current model in its select options even if unavailable.
      // Its legacy list contains only catalog entries, with the reasoning effort in brackets.
      const catalog = setup.models?.availableModels;
      if (
        resumeModel &&
        catalog &&
        !catalog.some(({ modelId }) => modelId === resumeModel || modelId.startsWith(`${resumeModel}[`))
      ) {
        throw new UnavailableResumeModel();
      }
      for (const [method, params] of updates) this.#onNotification(method, params);
      if (this.#opts.replayHistory && caps?.loadSession) this.#root.endTurn();
      this.#replaying = false;
    } else {
      setup = await openSession('session/new', { cwd: this.#opts.cwd, mcpServers });
      if (!setup.sessionId) throw new Error('agent returned no sessionId');
      this.#acpId = setup.sessionId;
      this.#root = this.#transcript(setup.sessionId, this.#opts.sessionId, this.#sink);
    }
    peer.onNotification((m, p) => this.#onNotification(m, p));
    this.#sink.externalId(this.#acpId);
    this.#config.read(setup);
    for (const [method, params] of afterSetup) this.#onNotification(method, params);
    await this.#config.applyStart(this.#opts);
    // The registry moves the session to idle, or straight into its first prompt.
  }

  #transcript(acpId: string, ourId: string, sink: BackendSink): Transcript {
    const t = new Transcript(ourId, this.#opts.cwd, sink);
    this.#byAcp.set(acpId, t);
    return t;
  }

  /* ---------- prompts (serialized; hub messages queue behind the user's turn) ---------- */

  prompt(text: string, _from?: 'desktop' | 'device', hooks?: PromptHooks): Promise<void> {
    return new Promise((resolve, reject) => {
      this.#queue.push({
        text,
        resolve,
        reject,
        canDeliver: hooks?.canDeliver,
        itemId: hooks?.itemId,
        interrupt: hooks?.whileWorking === 'interrupt',
        ...(hooks?.onStart ? { onStart: hooks.onStart } : {}),
        ...(hooks?.images?.length ? { images: hooks.images } : {}),
      });
      void this.#drain();
    });
  }

  sendNow(itemId: string): void {
    const turn = this.#queue.find((t) => t.itemId === itemId);
    if (!turn || !this.#canInterrupt()) return;
    turn.interrupt = true;
    turn.waitForTurn = false;
    void this.#drain();
  }

  #canInterrupt(): boolean {
    return (
      this.#promptActive &&
      !this.#interrupting &&
      !this.#compacting &&
      !this.#authLost &&
      !this.#permissions.hasPending
    );
  }

  #promptBlocks(turn: Turn) {
    return [
      { type: 'text', text: turn.text },
      ...(turn.images ?? []).map((image) => ({ type: 'image', mimeType: image.mimeType, data: image.data })),
    ];
  }

  #dropRevoked() {
    this.#queue = this.#queue.filter((turn) => {
      if (!turn.canDeliver || turn.canDeliver()) return true;
      turn.reject(Object.assign(new Error('cancelled'), { cancelled: true }));
      return false;
    });
  }

  async #drain(): Promise<void> {
    if (this.#steering || this.#closing) return;
    if (this.#proc.peer.closed) {
      // It takes nothing more, so the queue waits for #onExit. stdout can close before the exit event:
      // give that time to report its code, then stop a process that stayed without a connection.
      setTimeout(() => this.#retireConnection('The agent closed its connection.'), 500).unref();
      return;
    }
    // Any urgent turn can interrupt the active one. Recheck the whole queue before
    // choosing an interrupt, steering or dispatch, including requeued steering fallbacks.
    this.#dropRevoked();
    if (this.#busy) {
      const first = this.#queue[0];
      if (!first || !this.#canInterrupt()) return;
      const urgent = this.#queue.some((turn) => turn.interrupt);
      if (urgent) {
        // Steering waits for the running command: only a cancel reaches the agent now.
        this.#interrupting = true;
        this.#root.cancelling = true;
        this.#proc.peer.notify('session/cancel', { sessionId: this.#acpId });
      } else if (!first.waitForTurn && this.#supportsSteering) {
        this.#queue.shift();
        await this.#steer(first);
      }
      return;
    }
    const turn = this.#queue.shift();
    if (!turn) return;
    this.#busy = true;
    this.#promptActive = true;
    this.#interrupting = false;
    this.#compacting = /^\s*\/compact(?:\s|$)/.test(turn.text);
    // Messages already waiting share the transition out of the previous turn.
    for (const waiting of this.#queue) waiting.interrupt = false;
    this.#confirmHub = turn.confirm;
    turn.onStart?.();
    this.#sink.state('running', 'working');
    try {
      const res = await this.#proc.peer.request<{ stopReason?: string }>('session/prompt', {
        sessionId: this.#acpId,
        prompt: this.#promptBlocks(turn),
      });
      this.#root.endTurn();
      this.#permissions.cancelAll();
      const stop = res?.stopReason ?? 'end_turn';
      if (stop === 'refusal') {
        this.#sink.item('append', sys('warn', 'The agent declined this request.', 'refusal'));
      } else if (stop === 'max_tokens' || stop === 'max_turn_requests') {
        this.#sink.item('append', sys('warn', `The agent stopped early (${stop.replace(/_/g, ' ')}).`, stop));
      }
      if (stop === 'cancelled' && turn.confirm)
        turn.reject(Object.assign(new Error('Turn was cancelled'), { cancelled: true }));
      else {
        turn.confirm?.();
        turn.resolve();
      }
      this.#sink.state('idle', stop === 'cancelled' && !this.#interrupting ? 'stopped' : 'your turn');
    } catch (e) {
      this.#root.endTurn();
      this.#permissions.cancelAll();
      if (e instanceof JsonRpcError && e.code === -32603 && /^internal error$/i.test(e.message.trim())) {
        this.#retireConnection(e.message);
        turn.reject(e);
      } else if (this.#proc.peer.closed) {
        // stdout can close before the exit event. Prefer the actual exit code and stderr.
        setTimeout(() => this.#retireConnection(String(e)), 500).unref();
        turn.reject(e);
      } else if (this.isAlive()) {
        const c = this.#authLost ? { code: 'auth-expired' as const } : classify(e);
        this.#authLost = false;
        const msg = e instanceof Error ? e.message : String(e);
        const failure = Object.assign(new Error(msg), { failure: c });
        turn.reject(failure);
      } else turn.reject(e);
    } finally {
      this.#promptActive = false;
      this.#confirmHub = undefined;
      if (this.isAlive() && !this.#queue.length && !this.#steering) await this.#readUsage();
      this.#busy = false;
      if (this.#queue.length) void this.#drain();
    }
  }

  /** ACP steering never starts a turn itself. The regular queue owns the idle fallback. */
  async #steer(turn: Turn): Promise<void> {
    const cancelCount = this.#cancelCount;
    this.#steering = true;
    const fallback = () => {
      if (turn.signal?.aborted) return;
      if (this.#closing || !this.#proc.running) {
        turn.reject(new Error('agent exited'));
      } else if (cancelCount !== this.#cancelCount) {
        turn.reject(Object.assign(new Error('cancelled'), { cancelled: true }));
      } else {
        turn.waitForTurn = true;
        this.#queue.unshift(turn);
      }
    };
    try {
      const result = await withTimeout(
        this.#proc.peer.request<{ outcome?: string }>('_session/steering', {
          sessionId: this.#acpId,
          prompt: this.#promptBlocks(turn),
          _meta: { steering: { idleBehavior: 'promptRequired' } },
        }),
        10_000,
        'steering',
      );
      if (result.outcome === 'injected') {
        turn.onStart?.();
        turn.confirm?.();
        turn.resolve();
      } else if (result.outcome === 'promptRequired') {
        fallback();
      } else {
        throw new Error('The adapter could not confirm steering');
      }
    } catch (error) {
      if (error instanceof JsonRpcError && error.code === -32601) {
        this.#supportsSteering = false;
        fallback();
      } else {
        const message = error instanceof Error ? error.message : String(error);
        turn.reject(
          new RpcFailure('agent_failed', `Could not confirm Codex received the follow-up. ${message}`, {
            delivery: 'unconfirmed',
          }),
        );
      }
    } finally {
      this.#steering = false;
      void this.#drain();
    }
  }

  /** Context use for an agent without usage_update: its own usage command, run quietly between turns. */
  async #readUsage(): Promise<void> {
    const cmd = HARNESSES[this.#backend.id].usageCommand;
    if (!cmd || !this.#proc.running || this.#closing) return;
    this.#usageReply = '';
    try {
      await withTimeout(
        this.#proc.peer.request('session/prompt', {
          sessionId: this.#acpId,
          prompt: [{ type: 'text', text: cmd.prompt }],
        }),
        10_000,
        'usage',
      );
      const g = cmd.context.exec(this.#usageReply ?? '')?.groups;
      const used = Number(g?.used?.replace(/,/g, ''));
      const size = Number(g?.size?.replace(/,/g, ''));
      if (Number.isFinite(used) && size > 0) this.#sink.usage({ sessionUpdate: 'usage_update', used, size });
    } catch {
      // Best effort: no gauge this turn.
    } finally {
      this.#usageReply = null;
    }
  }

  async cancel(): Promise<void> {
    this.#cancelCount += 1;
    for (const t of this.#queue.splice(0))
      t.reject(Object.assign(new Error('cancelled'), { cancelled: true }));
    if (this.#busy && this.#root) this.#root.cancelling = true;
    this.#interrupting = false;
    this.#proc.peer.notify('session/cancel', { sessionId: this.#acpId });
    this.#permissions.cancelAll();
  }

  /** Cancel one sub-agent child (only when it advertised cancel). */
  cancelChild(childAcpId: string): boolean {
    if (!this.#childCancel.has(childAcpId)) return false;
    this.#proc.peer.notify('session/cancel', { sessionId: childAcpId });
    return true;
  }

  setMode(mode: ApprovalMode, init: boolean | RelaunchOpts = false): Promise<void> {
    this.#dropRevoked();
    return this.#config.setMode(mode, init);
  }

  setEffort(effort: string): Promise<void> {
    return this.#config.setEffort(effort);
  }

  setModel(model: string): Promise<void> {
    return this.#config.setModel(model);
  }

  async respond(requestId: string, optionId: string): Promise<void> {
    this.#permissions.respond(requestId, optionId);
    if (!this.#permissions.hasPending) this.#sink.state('running', 'working');
  }

  deliverHubMessage(text: string, _from: string, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.isAlive()) return reject(new Error('ACP connection is closed'));
      const abort = () => {
        const index = this.#queue.indexOf(turn);
        if (index >= 0) this.#queue.splice(index, 1);
        reject(signal?.reason);
      };
      const confirm = () => {
        signal?.removeEventListener('abort', abort);
        resolve();
      };
      const turn: Turn = {
        text,
        signal,
        confirm,
        resolve: confirm,
        reject: (error) => {
          signal?.removeEventListener('abort', abort);
          if (this.isAlive()) reportHubTurnFailure(this.#sink, error);
          reject(error);
        },
      };
      if (signal?.aborted) return abort();
      signal?.addEventListener('abort', abort, { once: true });
      this.#queue.push(turn);
      void this.#drain();
    });
  }

  #retireConnection(message: string): void {
    if (this.#closing || !this.#proc.running) return;
    this.#sink.item('append', sys('error', message, 'agent-error'));
    void this.close().catch((err) => this.#log.warn('ACP shutdown failed', { error: String(err) }));
    this.#sink.exited(null, this.#proc.tail());
  }

  /** open() failed: the registry reports the start error, so the kill that follows is not a crash. */
  abandon(): void {
    this.#closing = true;
  }

  async close(): Promise<void> {
    this.#closing = true;
    this.#permissions.cancelAll();
    if (this.#proc.running && this.#init?.agentCapabilities?.sessionCapabilities?.close) {
      await withTimeout(
        this.#proc.peer.request('session/close', { sessionId: this.#acpId }),
        2000,
        'close',
      ).catch(() => {});
    }
    await this.#proc.kill();
  }

  /* ---------- agent → client ---------- */

  #onNotification(method: string, params: unknown): void {
    if (method === 'session/update') {
      const p = params as { sessionId?: string; update?: AcpSessionUpdate };
      if (!p?.update || !p.sessionId) return;
      const t = this.#byAcp.get(p.sessionId);
      if (!t) return; // muted replay or unknown session
      this.#onUpdate(t, p.update);
      return;
    }
    if (method === 'auth/status_update') {
      const s = params as AcpAuthStatus;
      if (s?.state === 'unauthenticated') {
        // Mid-turn the failing prompt brings the sign-in card; only an idle sign-out needs its own line.
        if (this.#busy) this.#authLost = true;
        else this.#sink.item('append', sys('warn', 'The CLI reports it is signed out.', 'auth-expired'));
      }
    }
  }

  #onUpdate(t: Transcript, u: AcpSessionUpdate): void {
    if (t === this.#root && this.#confirmHub) {
      const text = (u as { content?: { text?: string } }).content?.text?.trim();
      if (
        u.sessionUpdate === 'tool_call' ||
        u.sessionUpdate === 'agent_thought_chunk' ||
        (u.sessionUpdate === 'agent_message_chunk' &&
          text &&
          !/^(?:You(?:['’]ve| have)\b|(?:API )?Error:|(?:usage limit|quota)\b)/i.test(text))
      )
        this.#confirmHub();
    }
    switch (u.sessionUpdate) {
      case 'subagent_update': {
        const s = u as Extract<AcpSessionUpdate, { sessionUpdate: 'subagent_update'; title?: string | null }>;
        const st = s.state?.state;
        // `unknown`: Codex unloaded its thread, so nothing more comes from it.
        const ended = st === 'idle' || st === 'unknown';
        let child = this.#byAcp.get(s.sessionId);
        if (!child) {
          // Codex also names sub-agents it knew from before, without a state: only a state says it works.
          const named = !st || ended;
          const childId = t.sink.subSession(
            s.sessionId,
            s.title || s.description || 'Sub-agent',
            named ? { named } : undefined,
          );
          child = this.#transcript(s.sessionId, childId, t.sink.childSink(childId));
          if (named) this.#childEnded.add(s.sessionId);
        }
        if (s.capabilities !== undefined) {
          if (s.capabilities?.cancel) this.#childCancel.add(s.sessionId);
          else this.#childCancel.delete(s.sessionId);
        }
        if (s.state && st) {
          // Unloaded after it had ended: its result stands.
          if (st === 'unknown' && this.#childEnded.has(s.sessionId)) return;
          const map: Record<string, SessionState> = {
            running: 'running',
            requires_action: 'waiting',
            idle: 'done',
            unknown: 'stopped',
          };
          const next = map[st] ?? 'running';
          const lost = this.#childLost.delete(s.sessionId);
          const continued = !ended && this.#childEnded.delete(s.sessionId);
          // Continued after it had finished, or its result came late: it may be archived by now, and this
          // brings it back. One the user deleted gets a new session.
          // Asked on every `running`: a deletion under way keeps the old one, and the next one counts.
          if (continued || st === 'running' || (lost && ended)) {
            const id = t.sink.subSession(s.sessionId, s.title || s.description || 'Sub-agent');
            if (id !== child.sessionId) child.moveTo(id, t.sink.childSink(id));
          }
          if (ended) {
            child.endTurn();
            this.#childEnded.add(s.sessionId);
            if (st === 'unknown') this.#childLost.add(s.sessionId);
          }
          const err = s.state.stopReason === 'error';
          child.sink.state(
            err ? 'error' : next,
            err ? (s.state.error?.message ?? 'failed') : s.title || undefined,
          );
        }
        return;
      }
      case 'session_message': {
        const m = u as { senderSessionId?: string | null; content?: unknown };
        const blocks = Array.isArray(m.content) ? m.content : m.content ? [m.content] : [];
        const text = blocks.map((b) => (b as { text?: string }).text ?? '').join('');
        if (text) t.sink.item('append', sys('info', text, 'subagent-message'));
        return;
      }
      case 'usage_update':
        t.sink.usage(u);
        return;
      case 'session_info_update': {
        const title = (u as { title?: string | null }).title;
        if (title && t === this.#root) t.sink.info({ title });
        return;
      }
      case 'config_option_update': {
        const opts = (u as { configOptions?: AcpConfigOption[] }).configOptions;
        if (t === this.#root) {
          this.#config.update(opts);
          this.#dropRevoked();
        }
        return;
      }
      case 'current_mode_update': {
        const native = (u as { currentModeId?: string }).currentModeId;
        if (t === this.#root) {
          this.#config.reportMode(native);
          this.#dropRevoked();
        }
        return;
      }
      case 'agent_message_chunk': {
        if (this.#usageReply !== null && t === this.#root) {
          this.#usageReply += (u as { content?: { text?: string } }).content?.text ?? '';
          return;
        }
        if (this.#skipUsageReply && this.#replaying && t === this.#root) return;
        // A CLI retrying a 429 on its own says so on a message chunk (_meta.rateLimit); show ag-rate.
        const rl = (u as { _meta?: { rateLimit?: RateMeta } })._meta?.rateLimit;
        if (rl) {
          this.#rateNotice(t, u, rl);
          return;
        }
        if (this.#replaying && t === this.#root && !this.#opts.replayHistory) return;
        t.apply(u);
        return;
      }
      default:
        // The quiet usage command's own echo and updates never reach the chat.
        if (this.#usageReply !== null && t === this.#root) return;
        if (this.#replaying && t === this.#root && u.sessionUpdate === 'user_message_chunk') {
          const text = (u as { content?: { text?: string } }).content?.text?.trim();
          this.#skipUsageReply = !!text && text === HARNESSES[this.#backend.id].usageCommand?.prompt;
          if (this.#skipUsageReply) return;
        }
        if (this.#replaying && t === this.#root && !this.#opts.replayHistory) return;
        t.apply(u);
    }
  }

  #rateNotice(t: Transcript, u: AcpSessionUpdate, rl: RateMeta): void {
    if (this.#replaying) return;
    if (rl.status !== 429) {
      // "retrying now": the card stops counting down.
      t.sink.state('running');
      return;
    }
    const raw = (u as { content?: { text?: string } }).content?.text?.trim() || '429 Too Many Requests';
    const msg = raw.split('\n')[0] ?? raw;
    const sec = Math.max(1, Number(rl.retryAfterSec) || 15);
    const at = new Date(Date.now() + sec * 1000).toISOString();
    const attempt = rl.attempt && rl.maxAttempts ? ` · attempt ${rl.attempt} of ${rl.maxAttempts}` : '';
    t.sink.item('append', sys('warn', `${msg}\nretrying at ${at}${attempt} · cli retries`, 'rate-limited'));
    t.sink.state('waiting', `retrying in ${sec} s`);
  }

  async #onRequest(method: string, params: unknown): Promise<unknown> {
    if (method === 'session/request_permission') {
      const request = params as AcpPermissionParams;
      const transcript = this.#byAcp.get(request.sessionId);
      if (transcript === this.#root) this.#confirmHub?.();
      return this.#permissions.request(request, this.#closing ? undefined : transcript, this.#opts.cwd);
    }
    // We declare no fs/terminal client capabilities (research: don't rely on them).
    throw new JsonRpcError(-32601, `method not supported by this client: ${method}`);
  }

  #onExit(): void {
    this.#permissions.cancelAll();
    // Still queued here: the CLI never saw these.
    for (const t of this.#queue.splice(0))
      t.reject(Object.assign(new Error('agent exited'), { notSent: true }));
    if (this.#closing) return;
    const code =
      this.#proc.exitCode ?? (this.#proc.exitSignal === 'SIGKILL' ? 137 : this.#proc.exitSignal ? 143 : null);
    this.#root?.endTurn();
    this.#sink.exited(code, this.#proc.tail());
  }
}
