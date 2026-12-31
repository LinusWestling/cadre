import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  type BackendId,
  HUB_DEFAULT_WAIT_S,
  HUB_LIMIT_RAISE_HINT,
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
import { type FirstTurnResult, type FirstTurnWatch, LOGIN_NEEDED } from './firstTurn.ts';
import type { HubLimitOverrides } from './limitOverrides.ts';
import {
  autoQueueable,
  checkApproval,
  checkSpawn,
  countRunningChildren,
  type HubLimits,
  isRunningChild,
  type SpawnCheckInput,
} from './policy.ts';
import { checkTarget } from './queries.ts';
import type { HubDeps } from './service.ts';
import { raceTimeout } from './wait.ts';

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
  /** The result is out: a later answer (hub stopped, parent closed) changes nothing. */
  done?: boolean;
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

/** What a parent is told about a child that never began its task. */
const neverStarted = (title: string, reason: string) =>
  `${title} never started: ${reason}. Respawn, pick another provider, or check the CLI.`;
const ABANDONED = 'The child was stopped or closed before its task started';

/**
 * Owner of spawn requests: pending cards, decided results, approved spawns still starting (they hold a
 * slot), the FIFO queue and its recheck timer. Limits and approval rules come from the pure `policy.ts`;
 * which children have finished comes from `HubReports` (read-only here). A request is decided when
 * the child's first turn is confirmed, not when its session exists (`FirstTurnWatch`).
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
  readonly #watch: FirstTurnWatch;
  /** `HubReports`: the child's start is settled, so its turns count again. */
  readonly #settled: (child: SessionSummary) => void;
  /** Start tasks waiting for their Claude Code child's hub connection, by child id. */
  readonly #gated = new Map<
    string,
    { p: PendingSpawn; by: SpawnResolution['by']; send: (prompt?: false) => Promise<void> }
  >();

  readonly #overrides: HubLimitOverrides;

  constructor(
    deps: HubDeps,
    finished: ReadonlySet<string>,
    connections: HubConnections,
    overrides: HubLimitOverrides,
    notice: (child: SessionSummary, text: string) => void,
    watch: FirstTurnWatch,
    settled: (child: SessionSummary) => void,
  ) {
    this.#overrides = overrides;
    this.#d = deps;
    this.#finished = finished;
    this.#connections = connections;
    this.#notice = notice;
    this.#watch = watch;
    this.#settled = settled;
  }

  /**
   * A gated start task's wait ended. Gone: the child was closed, nothing to hand over. Archived meanwhile:
   * record the task but don't wake the child (that would treat its assignment as a follow-up).
   */
  async #ungate(childId: string, r: HubReady): Promise<void> {
    const gated = this.#gated.get(childId);
    this.#gated.delete(childId);
    if (!gated) return;
    if (r === 'gone' || !this.#d.sessions.get(childId)) {
      this.#decide(gated.p, gated.by, childId, false, 'The child was closed before its task was delivered');
      return;
    }
    await gated.send(this.#d.sessions.get(childId)?.archived ? false : undefined);
  }

  /**
   * Shutdown runs after every session stopped: a task still waiting for its child's hub connection is
   * handed over now, which keeps it with the stopped child (a note), so a resume starts with it.
   */
  async dispose(): Promise<void> {
    const gated = [...this.#gated.values()];
    this.#gated.clear();
    this.#connections.stop();
    for (const g of gated)
      await g.send(false).catch((e: unknown) => this.#d.log.warn('task not kept', { error: String(e) }));
    if (this.#queueTimer) clearInterval(this.#queueTimer);
    for (const p of this.#pending.values())
      p.resolve({ status: 'denied', request_id: p.req.id, reason: 'hub stopped' });
    this.#pending.clear();
  }

  async spawn(caller: SessionSummary, input: HubToolInput<'spawn_session'>, signal?: AbortSignal) {
    await checkTarget(this.#d.sessions, input);
    // A plain folder has no worktrees: whatever was asked for, the child works in the folder with its parent.
    const inFolder = !(await this.#d.worktrees.hasRepository(caller.worktreePath));
    const spawnInput: SpawnInput = {
      provider: input.provider,
      title: input.title.trim(),
      task: input.task,
      worktree: inFolder ? 'parent' : (input.worktree ?? 'new'),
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
      ...(inFolder ? { inFolder } : {}),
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
      return { status: 'queued', request_id: req.id, reason: this.#agentReason(req) };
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
        if (p.done) return;
        p.done = true;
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

  #agentReason(req: SpawnRequest): string {
    return req.limitReached
      ? `${req.reason ?? 'Limit reached'}. ${HUB_LIMIT_RAISE_HINT}`
      : (req.reason ?? '');
  }

  async #awaitDecision(p: PendingSpawn, waitS: number, signal?: AbortSignal): Promise<SpawnResult> {
    const decided = this.#decided.get(p.req.id);
    if (decided) return decided.result;
    const stillPending = (): SpawnResult => ({
      status: p.req.state === 'queued' ? 'queued' : 'pending',
      request_id: p.req.id,
      ...(p.req.reason ? { reason: this.#agentReason(p.req) } : {}),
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
    const limits = this.#limits(parentId);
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
    return (
      !!parent &&
      !checkSpawn(this.#check(parent, provider)).limitReached &&
      (provider !== 'kimi' || this.#d.kimiAgentApproval?.() === true)
    );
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

  #limits(parentId: string): HubLimits {
    const base = this.#d.limits();
    const maxActive = this.#overrides.value(parentId, 'globalSubagents');
    return {
      ...base,
      maxRunningChildren: this.#overrides.value(parentId, 'perParent') ?? base.maxRunningChildren,
      maxRunningTotal: this.#overrides.value(parentId, 'tree') ?? base.maxRunningTotal,
      ...(maxActive !== undefined ? { maxActive } : {}),
    };
  }

  #check(parent: SessionSummary, provider: ProviderId): SpawnCheckInput {
    const providerCap = this.#overrides.value(parent.id, `provider:${provider}`);
    const sessions = this.#d.sessions.list({});
    return {
      parent,
      provider,
      runningChildren: this.runningChildren(parent.id),
      treeRunning: this.#treeRunning(parent.id),
      limits: this.#limits(parent.id),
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

  /**
   * Create the child session and its worktree, then hand it its TASK. The request is decided later,
   * when the child's first turn is confirmed or has failed to start (`#firstTurn`): `spawn_session`
   * and `wait` wait for that, the user's card does not.
   */
  async #start(p: PendingSpawn, by: SpawnResolution['by']): Promise<void> {
    p.starting = true;
    const parent = this.#d.sessions.get(p.req.parentSessionId);
    if (!parent) {
      this.#denied(p, by, 'parent session is gone');
      return;
    }
    const parentId = parent.id;
    this.#starting.set(p.req.id, { parentId, provider: p.input.provider });
    // Made for this child and not yet its own: goes again if the child never comes.
    let unused: string | undefined;
    const dropUnused = async () => {
      if (!unused) return;
      const path = unused;
      unused = undefined;
      // Without force: git keeps a checkout that holds changes.
      await this.#d.worktrees
        .remove(parent.repoId, path, false, true)
        .catch((e: unknown) => this.#d.log.warn('unused worktree kept', { path, error: String(e) }));
    };
    try {
      let cwd = parent.worktreePath;
      if (p.input.worktree === 'new') {
        cwd = (
          await this.#d.worktrees.createForSession(parent.worktreePath, p.input.title, {
            sessionTitle: p.input.title,
          })
        ).path;
        unused = cwd;
      }
      // Archived while the worktree was made: the registry would still take a child under it.
      if (this.#d.sessions.get(parentId)?.archived) {
        await dropUnused();
        this.#denied(p, by, 'parent chat archived');
        return;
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
      unused = undefined;
      this.#starting.delete(p.req.id);
      if (p.input.worktree === 'new') {
        await this.#d.worktrees
          .tag(cwd, { sessionId: child.id, sessionTitle: child.title })
          .catch(() => undefined);
      }
      // The card goes as soon as the child exists; whether it starts working is settled later.
      this.#d.bus.emit('hub.spawnResolved', {
        requestId: p.req.id,
        approved: true,
        childSessionId: child.id,
        by,
      });
      const msg = {
        fromSessionId: parentId,
        toSessionId: child.id,
        direction: 'task' as const,
        text: p.input.task,
      };
      const deliver = (signal: AbortSignal, prompt?: false) =>
        this.#d.sessions.deliverHubMessage({
          ...msg,
          signal,
          ...(prompt === false ? { deliver: false } : {}),
        });
      const firstTurn = () => this.#firstTurn(p, by, child.id, msg, (signal) => deliver(signal));
      const failed = (e: unknown) =>
        this.#d.log.warn('spawn verification failed', { child: child.id, error: String(e) });
      if (child.backend === 'claude-native') {
        // Claude Code loads its MCP servers after it starts: a task handed over at once can find no
        // report_to_parent yet. Wait (bounded) for the child's hub connection, without holding the parent.
        this.#gated.set(child.id, {
          p,
          by,
          send: async (prompt) => {
            if (prompt === false) {
              await deliver(new AbortController().signal, false);
              this.#decide(
                p,
                by,
                child.id,
                false,
                'The task was recorded only: the child is archived or the hub is stopping',
              );
            } else await firstTurn();
          },
        });
        void this.#connections
          .ready(child.id, this.#d.nativeHubWaitMs ?? NATIVE_HUB_WAIT_MS)
          .then((r) => this.#ungate(child.id, r))
          .catch((e: unknown) =>
            this.#d.log.warn('task not delivered', { child: child.id, error: String(e) }),
          );
      } else void firstTurn().catch(failed);
    } catch (e) {
      await dropUnused();
      const reason = `could not start: ${(e as Error).message}`;
      this.#denied(p, by, reason);
      this.#d.log.warn('spawn failed', { parent: parentId, error: String(e) });
      throw e;
    } finally {
      if (this.#starting.delete(p.req.id)) this.#startAllQueued();
    }
  }

  /**
   * Hand the child its TASK and decide the request once its first turn is confirmed. A child that
   * stays silent gets one relaunch of the same session (same worktree, same task, no second TASK
   * item); one that still does not start is marked and reported to its parent, once.
   */
  async #firstTurn(
    p: PendingSpawn,
    by: SpawnResolution['by'],
    childId: string,
    msg: { fromSessionId: string; toSessionId: string; direction: 'task'; text: string },
    send: (signal: AbortSignal) => Promise<HubPromptResult>,
  ): Promise<void> {
    const title = () => this.#d.sessions.get(childId)?.title ?? p.input.title;
    const why = (r: FirstTurnResult) =>
      r.started
        ? undefined
        : r.abandoned
          ? ABANDONED
          : neverStarted(title(), r.reason ?? 'the agent did not start');
    /** The child keeps its task and goes on with it after the login (loginResumes.ts). */
    const waitsForLogin = () => {
      const child = this.#d.sessions.get(childId);
      if (!child) return false;
      this.#settled(child);
      const cli = PROVIDERS[child.provider].label;
      this.#decide(
        p,
        by,
        childId,
        false,
        `${child.title} waits until the user logs in to ${cli} again. It keeps its task and continues by itself after that.`,
      );
      return true;
    };
    const first = await this.#watch.confirm(childId, send);
    if (first.reason === 'usage limit reached') {
      const child = this.#d.sessions.pauseForLimit(childId);
      this.#settled(child);
      this.#decide(
        p,
        by,
        childId,
        false,
        `${child.title} is paused on a provider usage limit and will continue when it resets.`,
      );
      return;
    }
    if (first.reason === LOGIN_NEEDED && waitsForLogin()) return;
    if (first.started || first.abandoned || !this.#d.sessions.get(childId)) {
      const child = this.#d.sessions.get(childId);
      // Checked: an idle moment under way (a finished turn) is a real one now.
      if (child) this.#settled(child);
      return this.#decide(p, by, childId, first.started, why(first));
    }
    this.#d.log.warn('spawned child did not start its task', { child: childId, reason: first.reason });
    const again = await this.#watch.confirm(childId, (signal) =>
      this.#d.sessions.relaunchHubTask({ ...msg, signal }),
    );
    if (again.reason === LOGIN_NEEDED && waitsForLogin()) return;
    if (again.started) {
      const child = this.#d.sessions.get(childId);
      if (child) this.#settled(child);
    } else if (!again.abandoned) {
      const reason = again.reason ?? 'the agent did not start';
      // Both at once: a parent in `wait` wakes on the first of them and must see the other too.
      const marked = this.#d.sessions.markStartFailed(childId, reason);
      const child = this.#d.sessions.get(childId);
      if (child && !child.archived) this.#notice(child, neverStarted(child.title, reason));
      await marked.catch((e: unknown) =>
        this.#d.log.warn('could not mark a failed start', { child: childId, error: String(e) }),
      );
    }
    this.#decide(p, by, childId, again.started, why(again));
  }

  /** The child's start is settled (confirmed, failed or given up): tell the agent and the log. */
  #decide(
    p: PendingSpawn,
    by: SpawnResolution['by'],
    childId: string,
    started: boolean,
    reason?: string,
  ): void {
    const result: SpawnResult = {
      status: 'started',
      request_id: p.req.id,
      session_id: childId,
      started,
      ...(reason ? { reason } : {}),
    };
    this.#d.log.info(started ? 'spawned' : 'spawn did not start', {
      parent: p.req.parentSessionId,
      child: childId,
      by,
      ...(reason ? { reason } : {}),
    });
    p.resolve(result);
  }

  #denied(p: PendingSpawn, by: SpawnResolution['by'], note: string): void {
    p.resolve({ status: 'denied', request_id: p.req.id, reason: note });
    this.#d.bus.emit('hub.spawnResolved', { requestId: p.req.id, approved: false, by, note });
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
    if (answer.worktree && !p.req.inFolder) p.input.worktree = answer.worktree;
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

  /**
   * Drop a session's requests that have not started: its cards and queued spawns (or only the queued
   * ones, which would start by themselves). One already starting is settled with its child.
   */
  withdraw(parentId: string, reason: string, which: 'all' | 'queued' = 'all') {
    for (const p of [...this.#pending.values()]) {
      if (p.req.parentSessionId !== parentId || p.starting) continue;
      if (which === 'queued' && p.req.state !== 'queued') continue;
      p.resolve({ status: 'denied', request_id: p.req.id, reason });
      this.#d.bus.emit('hub.spawnResolved', {
        requestId: p.req.id,
        approved: false,
        by: 'desktop',
        note: reason,
      });
    }
  }

  /** Withdraw the spawn requests of a closed parent. A gated child is settled by its own `gone`. */
  sessionGone(sessionId: string) {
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
