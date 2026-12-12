import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  type BackendId,
  HUB_DEFAULT_WAIT_S,
  type HubPromptResult,
  type HubToolInput,
  PROVIDERS,
  type ProviderId,
  type SessionSummary,
  type SpawnRequest,
  type SpawnResolution,
  type SpawnResult,
} from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import { providerSlotInUse } from '../sessions/registry.ts';
import type { HubConnections, HubReady } from './connections.ts';
import { HubToolError } from './error.ts';
import {
  autoQueueable,
  checkApproval,
  checkSpawn,
  countRunningChildren,
  isRunningChild,
  type SpawnCheckInput,
} from './policy.ts';
import { checkTarget } from './queries.ts';
import type { HubDeps } from './service.ts';

interface SpawnInput {
  provider: ProviderId;
  backend?: BackendId;
  model?: string;
  effort?: string;
  title: string;
  task: string;
  worktree: 'new' | 'parent';
}

interface PendingSpawn {
  req: SpawnRequest;
  input: SpawnInput;
  /** Resolves when the user (or auto-delegate) decides. */
  decided: Promise<SpawnResult>;
  resolve: (r: SpawnResult) => void;
  /** Wakes in-flight waits without deciding (the user queued it). */
  bump: EventEmitter;
  /** Decided and starting (worktree, session): no longer a card, can't be answered again. */
  starting?: boolean;
  /** Queued by auto-delegate itself (limit reached), not by the user's "Queue" answer. */
  autoQueued?: boolean;
}

const QUEUE_RECHECK_MS = 3000;
/** Longest a Claude Code child's task waits for its hub connection before it goes out anyway. */
const NATIVE_HUB_WAIT_MS = 30_000;
/** Decided spawn results kept so a later `wait({request_id})` still gets the answer. */
const MAX_DECIDED = 200;

export interface SpawnAnswer {
  approve: boolean;
  task?: string;
  provider?: ProviderId;
  backend?: BackendId;
  model?: string;
  effort?: string;
  worktree?: 'new' | 'parent';
  note?: string;
  queue?: boolean;
}

/**
 * Owner of spawn requests: pending cards, decided results, approved spawns still starting (they hold a
 * slot), the FIFO queue and its recheck timer. Limits and approval rules come from the pure `policy.ts`;
 * which children have finished comes from `HubReports` (read-only here).
 */
export class HubSpawns {
  readonly #d: HubDeps;
  readonly #pending = new Map<string, PendingSpawn>();
  readonly #decided = new Map<string, { parentId: string; result: SpawnResult }>();
  /** Approved spawns still being created, per parent (count against the limit). */
  readonly #starting = new Map<string, { parentId: string; provider: ProviderId }>();
  #queueTimer: NodeJS.Timeout | null = null;
  readonly #finished: ReadonlySet<string>;
  readonly #connections: HubConnections;
  readonly #notice: (child: SessionSummary, text: string) => void;
  /** Start tasks waiting for their Claude Code child's hub connection, by child id. */
  readonly #gated = new Map<string, (prompt?: false) => Promise<HubPromptResult>>();

  constructor(
    deps: HubDeps,
    finished: ReadonlySet<string>,
    connections: HubConnections,
    notice: (child: SessionSummary, text: string) => void,
  ) {
    this.#d = deps;
    this.#finished = finished;
    this.#connections = connections;
    this.#notice = notice;
  }

  /**
   * A gated start task's wait ended. Gone: the child was closed, nothing to hand over. Archived meanwhile:
   * record the task but don't wake the child (that would treat its assignment as a follow-up).
   */
  async #ungate(childId: string, r: HubReady): Promise<void> {
    const deliver = this.#gated.get(childId);
    this.#gated.delete(childId);
    if (!deliver || r === 'gone') return;
    const child = this.#d.sessions.get(childId);
    if (!child) return;
    const result = await deliver(child.archived ? false : undefined);
    if (!result.started && !child.archived && result.state !== 'paused')
      this.#notice(child, `Task did not start in ${child.title}. ${result.reason}`);
  }

  /**
   * Shutdown runs after every session stopped: a task still waiting for its child's hub connection is
   * handed over now, which keeps it with the stopped child (a note), so a resume starts with it.
   */
  async dispose(): Promise<void> {
    const gated = [...this.#gated.values()];
    this.#gated.clear();
    this.#connections.stop();
    for (const deliver of gated)
      await deliver(false).catch((e: unknown) => this.#d.log.warn('task not kept', { error: String(e) }));
    if (this.#queueTimer) clearInterval(this.#queueTimer);
    for (const p of this.#pending.values())
      p.resolve({ status: 'denied', request_id: p.req.id, reason: 'hub stopped' });
    this.#pending.clear();
  }

  async spawn(caller: SessionSummary, input: HubToolInput<'spawn_session'>, signal?: AbortSignal) {
    await checkTarget(this.#d.sessions, input);
    const spawnInput: SpawnInput = {
      provider: input.provider,
      title: input.title.trim(),
      task: input.task,
      worktree: input.worktree ?? 'new',
      ...(input.backend ? { backend: input.backend } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
    };
    const baseBranch = await this.#d.worktrees.branchOf(caller.worktreePath).catch(() => null);
    const worktreeBranch =
      spawnInput.worktree === 'new'
        ? await this.#d.worktrees.previewBranch(caller.worktreePath, spawnInput.title).catch(() => undefined)
        : undefined;
    const check = this.#check(caller, input.provider);
    const { limits, runningChildren: running, treeRunning } = check;
    const decision = checkSpawn(check);
    if (!decision.allowed) throw new HubToolError(`refused: ${decision.reason}`);
    const autoQueue = autoQueueable(check);

    const req: SpawnRequest = {
      id: randomUUID(),
      parentSessionId: caller.id,
      provider: input.provider,
      title: spawnInput.title,
      task: input.task,
      worktree: spawnInput.worktree,
      depth: decision.depth,
      autoApprovable: decision.autoApprovable,
      createdAt: new Date().toISOString(),
      state: autoQueue ? 'queued' : 'pending',
      parentTitle: caller.title,
      parentProvider: caller.provider,
      parentAutoDelegate: caller.autoDelegate,
      baseBranch,
      runningChildren: running,
      maxRunningChildren: limits.maxRunningChildren,
      treeRunning: treeRunning ?? 0,
      maxRunningTotal: limits.maxRunningTotal,
      maxDepth: limits.maxDepth,
      limitReached: decision.limitReached,
      hardLimit: decision.hardLimit ?? false,
      ...(worktreeBranch ? { worktreeBranch } : {}),
      ...(input.backend ? { backend: input.backend } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      ...(decision.reason ? { reason: decision.reason } : {}),
    };
    const pending = this.#track(req, spawnInput);
    if (autoQueue) pending.autoQueued = true;

    if (decision.autoApprovable) {
      // Auto-delegate within limits (D24). Never for Kimi, never past a limit (policy above).
      await this.#start(pending, 'auto-delegate');
    } else if (autoQueue) {
      this.#d.bus.emit('hub.spawnRequested', req);
      this.#d.log.info('spawn queued (auto-delegate, limit reached)', {
        parent: caller.id,
        reason: req.reason,
      });
      this.#ensureQueueTimer();
      // Nobody has to answer: tell the agent at once, it can `wait` on the request id.
      return { status: 'queued', request_id: req.id, ...(req.reason ? { reason: req.reason } : {}) };
    } else {
      this.#d.bus.emit('hub.spawnRequested', req);
      this.#d.log.info('spawn needs approval', {
        parent: caller.id,
        provider: req.provider,
        reason: req.reason,
      });
    }
    return this.#awaitDecision(pending, HUB_DEFAULT_WAIT_S, signal);
  }

  #track(req: SpawnRequest, input: SpawnInput): PendingSpawn {
    let resolve!: (r: SpawnResult) => void;
    const decided = new Promise<SpawnResult>((r) => {
      resolve = r;
    });
    const p: PendingSpawn = {
      req,
      input,
      decided,
      bump: new EventEmitter(),
      resolve: (r) => {
        this.#pending.delete(req.id);
        this.#decided.set(req.id, { parentId: req.parentSessionId, result: r });
        if (this.#decided.size > MAX_DECIDED)
          this.#decided.delete(this.#decided.keys().next().value as string);
        resolve(r);
      },
    };
    this.#pending.set(req.id, p);
    return p;
  }

  async #awaitDecision(p: PendingSpawn, waitS: number, signal?: AbortSignal): Promise<SpawnResult> {
    const decided = this.#decided.get(p.req.id);
    if (decided) return decided.result;
    const stillPending = (): SpawnResult => ({
      status: p.req.state === 'queued' ? 'queued' : 'pending',
      request_id: p.req.id,
      ...(p.req.reason ? { reason: p.req.reason } : {}),
    });
    const bumped = new Promise<SpawnResult>((resolve) => p.bump.once('bump', () => resolve(stillPending())));
    return raceTimeout(Promise.race([p.decided, bumped]), waitS * 1000, signal, stillPending);
  }

  /**
   * A child finished: the parent's open cards show the live count, so a "limit reached" card turns
   * into a normal approval card once a slot is free (it still waits for the user's answer).
   */
  #refreshCards(parentId: string) {
    const parent = this.#d.sessions.get(parentId);
    if (!parent) return;
    const limits = this.#d.limits();
    const running = this.runningChildren(parentId);
    const treeRunning = this.#treeRunning(parentId);
    for (const p of this.#pending.values()) {
      if (p.starting || p.req.parentSessionId !== parentId || p.req.state === 'queued') continue;

      const d = checkSpawn(this.#check(parent, p.input.provider));
      if (
        p.req.runningChildren === running &&
        p.req.treeRunning === treeRunning &&
        p.req.reason === d.reason &&
        p.req.maxRunningChildren === limits.maxRunningChildren &&
        p.req.maxRunningTotal === limits.maxRunningTotal
      )
        continue;
      const { reason: _old, ...rest } = p.req;
      p.req = {
        ...rest,
        runningChildren: running,
        maxRunningChildren: limits.maxRunningChildren,
        treeRunning,
        maxRunningTotal: limits.maxRunningTotal,
        limitReached: d.limitReached,
        hardLimit: d.hardLimit ?? false,
        ...(d.reason ? { reason: d.reason } : {}),
      };
      this.#d.bus.emit('hub.spawnRequested', p.req);
    }
  }

  hasSlot(parentId: string, provider: ProviderId): boolean {
    const parent = this.#d.sessions.get(parentId);
    return !!parent && !checkSpawn(this.#check(parent, provider)).limitReached;
  }

  runningChildren(parentId: string): number {
    return (
      countRunningChildren(this.#d.sessions.list({ parentId }), this.#finished) +
      [...this.#starting.values()].filter((s) => s.parentId === parentId).length
    );
  }

  /** Top-level session above `sessionId` (itself when it has no parent). */
  #rootOf(sessionId: string): string {
    let id = sessionId;
    for (let s = this.#d.sessions.get(id); s?.parentId; s = this.#d.sessions.get(s.parentId)) id = s.parentId;
    return id;
  }

  /** Running hub sessions anywhere under the top-level session of `sessionId`, plus spawns starting there. */
  #treeRunning(sessionId: string): number {
    const root = this.#rootOf(sessionId);
    const s = this.#d.sessions.get(root);
    let n = 0;
    for (const x of this.#d.sessions.list(s ? { repoId: s.repoId } : {})) {
      if (x.id === root || this.#rootOf(x.id) !== root) continue;
      if (isRunningChild(x, this.#finished)) n++;
    }
    for (const { parentId } of this.#starting.values()) if (this.#rootOf(parentId) === root) n++;
    return n;
  }

  #check(parent: SessionSummary, provider: ProviderId): SpawnCheckInput {
    const providerCap = this.#d.providerCap?.(provider);
    const sessions = this.#d.sessions.list({});
    return {
      parent,
      provider,
      runningChildren: this.runningChildren(parent.id),
      treeRunning: this.#treeRunning(parent.id),
      limits: this.#d.limits(),
      active: sessions.filter((s) => s.origin === 'hub' && providerSlotInUse(s)).length + this.#starting.size,
      ...(providerCap !== undefined
        ? {
            providerCap,
            providerRunning:
              sessions.filter((s) => s.provider === provider && providerSlotInUse(s)).length +
              [...this.#starting.values()].filter((s) => s.provider === provider).length,
          }
        : {}),
      kimiAgentApproval: this.#d.kimiAgentApproval?.() === true,
    };
  }

  /** Create the child session, its worktree and deliver the TASK. */
  async #start(p: PendingSpawn, by: SpawnResolution['by']): Promise<SpawnResult> {
    p.starting = true;
    const parent = this.#d.sessions.get(p.req.parentSessionId);
    if (!parent) {
      const r: SpawnResult = { status: 'denied', request_id: p.req.id, reason: 'parent session is gone' };
      p.resolve(r);
      this.#d.bus.emit('hub.spawnResolved', {
        requestId: p.req.id,
        approved: false,
        by,
        note: 'parent session is gone',
      });
      return r;
    }
    const parentId = parent.id;
    this.#starting.set(p.req.id, { parentId, provider: p.input.provider });
    try {
      let cwd = parent.worktreePath;
      if (p.input.worktree === 'new') {
        cwd = (
          await this.#d.worktrees.createForSession(parent.worktreePath, p.input.title, {
            sessionTitle: p.input.title,
          })
        ).path;
      }
      const req = {
        repoId: parent.repoId,
        cwd,
        provider: p.input.provider,
        title: p.input.title,
        origin: 'hub' as const,
        parentId,
        // Children never inherit auto-delegate (D24).
        autoDelegate: false,
        ...(p.input.backend ? { backend: p.input.backend } : {}),
        ...(p.input.model ? { model: p.input.model } : {}),
        ...(p.input.effort ? { effort: p.input.effort } : {}),
      };
      // A child starts in its parent's permission mode (Yolo too: the user chose it for this work).
      // An agent without that mode gets its usual default instead.
      const child = await this.#d.sessions.create({ ...req, mode: parent.mode }).catch((e: unknown) => {
        if ((e as { code?: string }).code !== 'unsupported') throw e;
        return this.#d.sessions.create(req);
      });
      this.#starting.delete(p.req.id);
      if (p.input.worktree === 'new') {
        await this.#d.worktrees
          .tag(cwd, { sessionId: child.id, sessionTitle: child.title })
          .catch(() => undefined);
      }
      const deliver = (prompt?: false) =>
        this.#d.sessions.deliverHubMessage({
          fromSessionId: parentId,
          toSessionId: child.id,
          direction: 'task',
          text: p.input.task,
          ...(prompt === false ? { deliver: false } : {}),
        });
      if (child.backend === 'claude-native') {
        // Claude Code loads its MCP servers after it starts: a task handed over at once can find no
        // report_to_parent yet. Wait (bounded) for the child's hub connection, without holding the parent.
        this.#gated.set(child.id, deliver);
        void this.#connections
          .ready(child.id, this.#d.nativeHubWaitMs ?? NATIVE_HUB_WAIT_MS)
          .then((r) => this.#ungate(child.id, r))
          .catch((e: unknown) =>
            this.#d.log.warn('task not delivered', { child: child.id, error: String(e) }),
          );
      }
      const delivery = child.backend === 'claude-native' ? undefined : await deliver();
      const result: SpawnResult = {
        status: 'started',
        request_id: p.req.id,
        session_id: child.id,
        started: delivery?.started ?? false,
        ...(delivery?.started
          ? {}
          : { reason: delivery?.reason ?? 'Task is waiting for the native hub connection' }),
      };
      p.resolve(result);
      this.#d.bus.emit('hub.spawnResolved', {
        requestId: p.req.id,
        approved: true,
        childSessionId: child.id,
        by,
      });
      this.#d.log.info('spawned', { parent: parentId, child: child.id, provider: child.provider, by });
      return result;
    } catch (e) {
      const reason = `could not start: ${(e as Error).message}`;
      const result: SpawnResult = { status: 'denied', request_id: p.req.id, reason };
      p.resolve(result);
      this.#d.bus.emit('hub.spawnResolved', { requestId: p.req.id, approved: false, by, note: reason });
      this.#d.log.warn('spawn failed', { parent: parentId, error: String(e) });
      throw e;
    } finally {
      if (this.#starting.delete(p.req.id)) this.#startAllQueued();
    }
  }

  listRequests(): SpawnRequest[] {
    return [...this.#pending.values()].filter((p) => !p.starting).map((p) => p.req);
  }

  async respond(requestId: string, answer: SpawnAnswer, by: 'desktop' | 'device'): Promise<void> {
    const p = this.#pending.get(requestId);
    if (!p || p.starting) return fail('not_found', 'this spawn request was already decided or withdrawn');
    if (!answer.approve) {
      const note = answer.note?.trim();
      p.resolve({
        status: 'denied',
        request_id: requestId,
        ...(note ? { reason: `denied by the user: ${note}` } : {}),
      });
      this.#d.bus.emit('hub.spawnResolved', { requestId, approved: false, by, ...(note ? { note } : {}) });
      return;
    }
    // The card lets the user edit agent, model, task and workspace (ag-spawn).
    if (answer.provider) p.input.provider = answer.provider;
    if (answer.backend) p.input.backend = answer.backend;
    // A backend of another provider than the one now chosen can't be kept.
    if (p.input.backend && !PROVIDERS[p.input.provider].backends.includes(p.input.backend))
      delete p.input.backend;
    if (answer.effort !== undefined) {
      if (answer.effort) p.input.effort = answer.effort;
      else delete p.input.effort;
    }
    if (answer.model !== undefined) {
      if (answer.model) p.input.model = answer.model;
      else delete p.input.model;
    }
    if (answer.task?.trim()) p.input.task = answer.task;
    if (answer.worktree) p.input.worktree = answer.worktree;
    p.req = {
      ...p.req,
      provider: p.input.provider,
      task: p.input.task,
      worktree: p.input.worktree,
      ...(p.input.model ? { model: p.input.model } : {}),
      ...(p.input.effort ? { effort: p.input.effort } : {}),
    };
    if (p.input.backend) p.req.backend = p.input.backend;
    else delete p.req.backend;
    if (!p.input.model) delete p.req.model;
    if (!p.input.effort) delete p.req.effort;

    const parent = this.#d.sessions.get(p.req.parentSessionId);
    if (!parent) {
      p.resolve({ status: 'denied', request_id: requestId, reason: 'parent session is gone' });
      this.#d.bus.emit('hub.spawnResolved', {
        requestId,
        approved: false,
        by,
        note: 'parent session is gone',
      });
      return fail('not_found', 'the parent session is gone');
    }
    const running = this.runningChildren(parent.id);
    const treeRunning = this.#treeRunning(parent.id);
    if (answer.queue) {
      p.req = { ...p.req, state: 'queued', runningChildren: running, treeRunning };
      this.#d.bus.emit('hub.spawnRequested', p.req);
      p.bump.emit('bump');
      this.#ensureQueueTimer();
      this.#startQueued(parent.id);
      return;
    }
    // Re-check after approval: new concurrency caps are hard; parent and tree caps retain the one-time override.
    const check = checkApproval({
      ...this.#check(parent, p.input.provider),
      sawLimit: p.req.limitReached === true && !p.req.hardLimit,
    });
    if (!check.ok) {
      p.req = {
        ...p.req,
        limitReached: check.limitReached,
        hardLimit: checkSpawn(this.#check(parent, p.input.provider)).hardLimit ?? false,
        reason: check.reason,
        runningChildren: running,
        treeRunning,
      };
      this.#d.bus.emit('hub.spawnRequested', p.req);
      p.bump.emit('bump');
      return fail('conflict', check.reason);
    }
    await this.#start(p, by).catch((e) =>
      fail('agent_failed', `could not start the session: ${(e as Error).message}`),
    );
  }

  #ensureQueueTimer() {
    if (this.#queueTimer) return;
    this.#queueTimer = setInterval(() => {
      const parents = new Set(
        [...this.#pending.values()].filter((p) => p.req.state === 'queued').map((p) => p.req.parentSessionId),
      );
      if (parents.size === 0 && this.#queueTimer) {
        clearInterval(this.#queueTimer);
        this.#queueTimer = null;
      }
      for (const id of parents) this.#startQueued(id);
    }, QUEUE_RECHECK_MS);
    this.#queueTimer.unref();
  }

  /** A slot freed up somewhere: the tree limit spans parents, so every parent with a queue gets a look. */
  #startAllQueued() {
    const parents = new Set(
      [...this.#pending.values()].filter((p) => p.req.state === 'queued').map((p) => p.req.parentSessionId),
    );
    for (const id of parents) this.#startQueued(id);
  }

  /** Start queued spawns of a parent (oldest first) while it has free child and tree slots. */
  #startQueued(parentId: string) {
    const queued = [...this.#pending.values()].filter(
      (p) => p.req.parentSessionId === parentId && p.req.state === 'queued' && !p.starting,
    );
    const parent = this.#d.sessions.get(parentId);
    if (!parent || parent.archived) return;
    for (const p of queued) {
      const decision = checkSpawn(this.#check(parent, p.input.provider));
      if (!decision.allowed || decision.limitReached) continue;
      this.#start(p, p.autoQueued ? 'auto-delegate' : 'desktop').catch(() => undefined);
    }
  }

  async waitRequest(caller: SessionSummary, requestId: string, waitS: number, signal?: AbortSignal) {
    const decided = this.#decided.get(requestId);
    if (decided) {
      if (decided.parentId !== caller.id) throw new HubToolError('not your spawn request');
      return decided.result;
    }
    const p = this.#pending.get(requestId);
    if (!p || p.req.parentSessionId !== caller.id) throw new HubToolError('no such spawn request');
    return this.#awaitDecision(p, waitS, signal);
  }

  /**
   * A slot may have freed up: start what the queue allows, then (for a parent whose child just
   * finished) refresh that parent's open cards with the live counts.
   */
  slotsChanged(refreshCardsFor?: string) {
    this.#startAllQueued();
    const parents = new Set([...this.#pending.values()].map((p) => p.req.parentSessionId));
    if (refreshCardsFor !== undefined) parents.add(refreshCardsFor);
    for (const id of parents) this.#refreshCards(id);
  }

  /** Withdraw the spawn requests of a closed parent. */
  sessionGone(sessionId: string) {
    this.#gated.delete(sessionId);
    for (const p of [...this.#pending.values()]) {
      if (p.req.parentSessionId !== sessionId) continue;
      p.resolve({ status: 'denied', request_id: p.req.id, reason: 'parent session closed' });
      this.#d.bus.emit('hub.spawnResolved', {
        requestId: p.req.id,
        approved: false,
        by: 'desktop',
        note: 'parent closed',
      });
    }
  }
}

function raceTimeout<T>(
  p: Promise<T>,
  ms: number,
  signal: AbortSignal | undefined,
  onTimeout: () => T,
): Promise<T> {
  return new Promise<T>((resolve) => {
    const done = (v: T) => {
      clearTimeout(t);
      signal?.removeEventListener('abort', abort);
      resolve(v);
    };
    const abort = () => done(onTimeout());
    const t = setTimeout(abort, ms);
    signal?.addEventListener('abort', abort, { once: true });
    p.then(done);
  });
}
