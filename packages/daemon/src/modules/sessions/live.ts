import { randomUUID } from 'node:crypto';
import {
  type AgentBackendInfo,
  type ApprovalMode,
  type BackendId,
  type ChatItem,
  EFFORT_ID_RE,
  type GitOpResult,
  HUB_LIMIT_RAISE_HINT,
  type HubPromptResult,
  type HubToolInput,
  hasTasks,
  INACTIVE_STATES,
  inactiveSince,
  type ModelOption,
  type ParsedParams,
  type PermissionRequest,
  PROVIDERS,
  type ProviderId,
  type ProviderUsage,
  type QuestionAnswers,
  type SessionState,
  type SessionSummary,
  type SessionTask,
  type ToolCall,
  type WhileWorking,
} from '@aieditor/shared';
import { fail, RpcFailure } from '../../core/errors.ts';
import type { EventBus } from '../../core/events.ts';
import type { Logger } from '../../core/log.ts';
import type {
  AgentBackend,
  BackendSession,
  BackendSink,
  HubLaunch,
  PromptAuthority,
  RelaunchOpts,
} from '../agents/backend.ts';
import { agentEnv } from '../agents/env.ts';
import type { SubagentHistory } from '../agents/index.ts';
import type { RepoRegistry } from '../repos/index.ts';
import type { SettingsStore } from '../settings/index.ts';
import { parseUsageLimit, readAcpUsage } from '../usage/index.ts';
import { Approvals } from './approvals.ts';
import { AUTO_RESUME_DELAY_MS, AUTO_RESUME_PROMPT } from './autoResume.ts';
import { BackendCatalog } from './backendCatalog.ts';
import { removeImages } from './images.ts';
import { removePastes } from './longPrompt.ts';
import { PromptDelivery } from './promptDelivery.ts';
import {
  type CheckoutRecovery,
  type CreateSessionRequest,
  type HubDelivery,
  type HubDeliveryResult,
  type HubLimitFor,
  hubEnvelope,
  limitStatus,
  type PromptImage,
  type PromptSource,
  providerSlotInUse,
  type ReadIntegrations,
  type SessionRegistry,
  taskEnvelope,
} from './registry.ts';
import { mainTaskRepo, taskParent, taskRepo } from './repoTasks.ts';
import { revertToolCall } from './revertEdit.ts';
import { SessionTasks } from './sessionTasks.ts';
import { type Entry, SessionStore, wasWorking } from './store.ts';
import { backfillSubagents } from './subagentBackfill.ts';
import {
  newTimeline,
  now,
  putItem,
  recentPatch,
  settleItems,
  systemItem,
  type Transcript,
  transcriptSince,
} from './timeline.ts';
import { StateWaiters } from './waiters.ts';

/** How long Stop waits for the CLI to end its turn before shutting it down. */
const STOP_GRACE_MS = 5_000;

export interface LiveRegistryDeps {
  plan?: import('./sessionTasks.ts').BoardPolicy;
  dataDir: string;
  bus: EventBus;
  log: Logger;
  settings: SettingsStore;
  repos?: RepoRegistry;
  /** Base env for agent children (CLAUDE* stripped). */
  env?: () => Record<string, string>;
  /** Claude's sub-agent files (agents' reader): fills finished sub-agents' chats on load. Without it, no backfill. */
  subagentHistory?: SubagentHistory;
}

/** Short title from the first prompt. */
export function titleFrom(prompt: string | undefined): string {
  const t = (prompt ?? '')
    .replace(/#scenario:\S+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return 'New session';
  const words = t.split(' ').slice(0, 7).join(' ');
  return words.length > 60 ? `${words.slice(0, 57)}…` : words;
}

/**
 * The live session registry (W2). Owns ids, the session lifecycle (create, start, archive, close),
 * in-flight starts (`#launch`), the approval queue and mode switching. Persistence lives in store.ts,
 * backends in backendCatalog.ts, transcripts in timeline.ts, prompt hand-off in promptDelivery.ts.
 * Backends only translate one CLI (agents/backend.ts).
 */
/** What an agent whose turn was cut off by a sign-out gets once the user has signed in and chose to go on. */
const SIGNED_IN_PROMPT = 'You are signed in again. Continue where you stopped.';

/** After a message was handed to a session, the memory guard leaves its CLI alone this long. */
const INPUT_QUIET_MS = 60_000;

export class LiveSessionRegistry implements SessionRegistry {
  #deps: LiveRegistryDeps;
  #store: SessionStore;
  readonly #tasks: SessionTasks;
  #catalog: BackendCatalog;
  #delivery: PromptDelivery;
  #approvals: Approvals;
  #hubLimitFor?: HubLimitFor;
  #hub: ((s: SessionSummary) => HubLaunch | null) | null = null;
  #recoverCheckout?: CheckoutRecovery;
  #integrations: ReadIntegrations | null = null;
  #usage: ((s: SessionSummary, raw: unknown) => void) | null = null;
  readonly #providerUsage = new Map<ProviderId, ProviderUsage>();
  #waiters = new StateWaiters((id) => this.get(id));
  /** stopAll ran (quit): no CLI starts any more (D14). */
  #stopping = false;
  /** Conversations whose CLI record is being erased (`backend:id`). */
  #erasing = new Set<string>();
  /** Reserve a provider slot while a handoff's task link is written, before publishing the new chat. */
  readonly #handoffs = new Set<SessionSummary>();
  /** Process operations can outlive a session entry or its live CLI handle. */
  readonly #processOperations = new Set<Promise<void>>();

  constructor(deps: LiveRegistryDeps) {
    this.#deps = deps;
    this.#store = new SessionStore(deps.dataDir, deps.log);
    this.#tasks = new SessionTasks(this.#store, deps.bus, deps.plan);
    this.#catalog = new BackendCatalog(deps.dataDir, deps.log);
    this.#approvals = new Approvals(deps.bus);
    this.#delivery = new PromptDelivery({
      dataDir: deps.dataDir,
      log: deps.log,
      prompts: () => deps.settings.get().prompts,
      tasksAvailable: () => this.#store.tasksAvailable,
      taskAdmin: (e) => deps.plan?.level('board', taskRepo(e.summary)) === 'admin',
      shared: (e) =>
        this.list().some(
          (s) =>
            s.id !== e.summary.id &&
            taskParent(s) &&
            taskRepo(s) === taskRepo(e.summary) &&
            !s.archived &&
            (['starting', 'running', 'waiting'].includes(s.state) ||
              (s.state === 'idle' && Boolean(this.#store.get(s.id)?.live))),
        ),
      item: (e, op, item) => this.#item(e, op, item),
      update: (e, patch) => this.#update(e, patch),
      closeSignedOut: (e, live) => {
        // Another operation may have detached this CLI and started its close already.
        if (e.live !== live) return;
        e.live = undefined;
        void this.#closeCli(live).catch((err) => deps.log.warn('close failed', { error: String(err) }));
        this.#settleTools(e);
        this.#stopSubagents(e);
      },
      save: (e, immediate) => this.#store.save(e, immediate),
      usage: (e, raw) => this.#recordUsage(e, raw),
      claimSlot: (e) => this.#claimSlot(e),
      retry: (id) => this.retry(id),
      resume: (e, signal, recycle) => this.#resume(e, signal, recycle),
      limit: (provider) => this.#providerUsage.get(provider)?.limitHit,
    });
  }

  /* ---------------- persistence ---------------- */

  /** Load persisted sessions as stopped; the hub may recover interrupted trees after startup (D56). */
  async load(): Promise<void> {
    await this.#catalog.load();
    await this.#store.load((e, wasLive) => {
      // Tool calls that never finished were cut off by the quit.
      if (wasLive) this.#settleTools(e, false);
      else this.#syncRecent(e, false);
    }, this.#deps.repos);
    // A sub-agent never outlives its session in the list: put away any an earlier run left behind.
    for (const { summary: s } of [...this.#store.all()]) {
      if (s.origin !== 'subagent' || s.archived || !s.parentId) continue;
      const parent = this.#store.get(s.parentId);
      if (!parent || parent.summary.archived) await this.archive(s.id, true);
    }
    // Sub-agents saved before their own transcript was followed: fill their chat in the background.
    const history = this.#deps.subagentHistory;
    if (!history) return;
    void backfillSubagents(this.#store.all(), {
      history,
      get: (id) => this.#store.get(id),
      update: (e, patch) => this.#update(e, patch),
      append: (e, item) => this.#item(e, 'append', item),
    }).catch((err) => this.#deps.log.warn('sub-agent transcript backfill failed', { error: String(err) }));
  }

  /* ---------------- backends and models ---------------- */

  registerBackend(backend: AgentBackend): void {
    this.#catalog.register(backend);
  }

  backend(id: BackendId): AgentBackend | undefined {
    return this.#catalog.get(id);
  }

  models(id: BackendId, refresh = false): Promise<ModelOption[]> {
    return this.#catalog.models(id, refresh);
  }

  probeAll(force = false): Promise<AgentBackendInfo[]> {
    return this.#catalog.probeAll(force);
  }

  /**
   * A CLI launched with the old model or effort is switched once it is up. Before the launch the change is just
   * recorded, and the launch takes it. False: a later choice took this one's place, or it is already in force.
   */
  async #takesPick(e: Entry, kind: 'model' | 'effort', value: string): Promise<boolean> {
    if (!e.starting || !e.launched) return true;
    e.picked = { ...e.picked, [kind]: value };
    await e.starting;
    if (this.#store.get(e.summary.id) !== e) fail('conflict', 'The session closed during the change.');
    if (e.picked?.[kind] !== value) return false;
    delete e.picked[kind];
    return e.summary[kind] !== value;
  }

  async setModel(sessionId: string, model: string, opts: RelaunchOpts = {}): Promise<SessionSummary> {
    const e = this.#store.require(sessionId);
    if (e.childExternalId) fail('unsupported', "a sub-agent uses its parent's model");
    if ((e.picked?.model ?? e.summary.model) === model) return e.summary;
    if (!(await this.#takesPick(e, 'model', model))) return e.summary;
    if (!e.live) {
      // Not running: used when it starts again (retry / resume).
      this.#update(e, { model });
      return e.summary;
    }
    if (!e.live.setModel) return fail('unsupported', 'this agent keeps its model for the whole session');
    await e.live.setModel(model, opts);
    // Queued behind running sub-agents: the model changes (and says so) when the CLI restarts.
    if (e.summary.pendingRelaunch?.reason !== 'model') this.#update(e, { model });
    return e.summary;
  }

  async setEffort(sessionId: string, effort: string, opts: RelaunchOpts = {}): Promise<SessionSummary> {
    const e = this.#store.require(sessionId);
    if (e.childExternalId) fail('unsupported', "a sub-agent uses its parent's effort");
    if (!EFFORT_ID_RE.test(effort)) fail('bad_request', 'not an effort level');
    if ((e.picked?.effort ?? e.summary.effort) === effort) return e.summary;
    const levels = await this.#catalog.effortLevels(e.summary.backend);
    if (levels && !levels.includes(effort))
      fail('bad_request', `${e.summary.backend} takes these effort levels: ${levels.join(', ')}`);
    if (!(await this.#takesPick(e, 'effort', effort))) return e.summary;
    if (!e.live) {
      // Not running: used when it starts again (retry / resume).
      this.#update(e, { effort });
      return e.summary;
    }
    if (!e.live.setEffort) return fail('unsupported', 'this agent keeps its effort for the whole session');
    await e.live.setEffort(effort, opts);
    if (e.summary.pendingRelaunch?.reason !== 'effort') this.#update(e, { effort });
    return e.summary;
  }

  /* ---------------- queries ---------------- */

  list(filter: { repoId?: string; parentId?: string } = {}): SessionSummary[] {
    return this.#store
      .all()
      .map((e) => e.summary)
      .filter((s) => (filter.repoId ? s.repoId === filter.repoId : true))
      .filter((s) => (filter.parentId ? s.parentId === filter.parentId : true))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  get(sessionId: string): SessionSummary | undefined {
    return this.#store.get(sessionId)?.summary;
  }

  items(sessionId: string): ChatItem[] {
    return this.#store.require(sessionId).items;
  }

  transcript(sessionId: string, since?: string): Transcript {
    return transcriptSince(this.#store.require(sessionId), since);
  }

  /* ---------------- events ---------------- */

  #update(e: Entry, patch: Partial<SessionSummary>): void {
    const parentWaitingOnLimit = patch.state === 'waiting' && !e.summary.parentId && e.turnLimit;
    if (parentWaitingOnLimit || (patch.state && ['idle', 'error', 'done', 'stopped'].includes(patch.state))) {
      if (e.turnLimit && !e.stopTimer && !e.closing && !patch.archived && !e.hubStop?.signal.aborted) {
        patch = { ...patch, ...this.#limitPause(e, e.turnLimit) };
        this.#delivery.stopRetry(e);
        this.#blockHub(e, limitStatus(e.turnLimit));
        e.hubStop = undefined;
      }
      e.turnLimit = undefined;
    }
    // A resumed or archived conversation is no longer a new chat, even if it started outside the composer.
    if (patch.state === 'paused' || patch.archived) {
      delete e.firstPrompt;
      delete e.canOfferTask;
      patch = { ...patch, taskOffer: undefined };
    }
    if (patch.state === 'running' && !e.turnLimit && e.summary.origin === 'hub') {
      const hit = this.#providerUsage.get(e.summary.provider)?.limitHit;
      if (hit && (!hit.resetsAt || Date.parse(hit.resetsAt) > Date.now())) this.#markLimit(e, hit);
    }
    if (e.stopTimer && patch.state) {
      if (patch.state === 'running' || patch.state === 'waiting') {
        patch = { ...patch, statusLine: 'stopping' };
      } else {
        clearTimeout(e.stopTimer);
        e.stopTimer = undefined;
      }
    }
    const leavingPause = patch.state && patch.state !== 'paused';
    const clearingResume = 'autoResumeAt' in patch && !patch.autoResumeAt;
    if (e.summary.autoResumeAt && (leavingPause || clearingResume)) {
      e.lastParentResumeAt = e.summary.autoResumeAt;
      patch = { ...patch, autoResumeAt: undefined };
    }
    const neededLogin = e.summary.state === 'login-needed';
    if (patch.state === 'login-needed' && !neededLogin) patch = { ...patch, loginNeededAt: now() };
    else if (patch.state && patch.state !== 'login-needed' && neededLogin)
      patch = { ...patch, loginNeededAt: undefined };
    const state = patch.state;
    if (state) {
      if (state === 'waiting' && e.summary.state !== 'waiting') patch = { ...patch, waitingAt: now() };
      else if (state !== 'waiting' && e.summary.waitingAt) patch = { ...patch, waitingAt: undefined };
      const inactive = INACTIVE_STATES.includes(state);
      if (!inactive) patch = { ...patch, inactiveAt: undefined };
      else if (!INACTIVE_STATES.includes(e.summary.state)) patch = { ...patch, inactiveAt: now() };
      // Saved by an older version: keep the time it has, before this update replaces `updatedAt`.
      else if (!e.summary.inactiveAt) patch = { ...patch, inactiveAt: e.summary.updatedAt };
    }
    if (patch.state && patch.state !== 'starting') e.loginRetry = false;
    if (patch.state && patch.state !== 'starting' && patch.state !== 'error') e.loginUnfinished = false;
    // Its CLI is gone (asleep, exited, archived): what that had in the background went with it.
    if (hasTasks(e.summary) && !e.live) patch = { ...patch, background: undefined, lingering: undefined };
    e.summary = { ...e.summary, ...patch, updatedAt: now() };
    this.#deps.bus.emit('session.updated', e.summary);
    this.#store.save(e);
    this.#waiters.notify();
    // Its turn ended or began without a restart: the CLI was logged in from its own terminal.
    if (e.heldHub && e.live && !e.starting && !e.freshening && patch.state === 'idle')
      queueMicrotask(() => {
        if (e.summary.state === 'idle' && !e.starting && !e.closing) this.#delivery.releaseHeld(e);
      });
  }

  #item(e: Entry, _op: 'append' | 'replace', item: ChatItem): void {
    if (item.kind === 'agent' && e.firstPrompt === true) delete e.firstPrompt;
    const op = putItem(e, item);
    this.#deps.bus.emit('session.item', { sessionId: e.summary.id, op, item });
    this.#store.save(e);
    if (item.kind === 'tool' || item.kind === 'plan') this.#syncRecent(e);
  }

  /**
   * Keep `recent` / `toolCount` (the sidebar's one-line command) and `plan` (the Live Activity's progress) in step
   * with the transcript; emits only on change.
   */
  #syncRecent(e: Entry, emit = true): void {
    const patch = recentPatch(e.items, e.summary);
    if (!patch) return;
    if (emit) this.#update(e, patch);
    else e.summary = { ...e.summary, ...patch };
  }

  #system(e: Entry, level: 'info' | 'warn' | 'error', text: string, code?: string): void {
    this.#item(e, 'append', systemItem(level, text, code));
  }

  /** Mark running tool calls of a stopped session as cancelled. */
  #settleTools(e: Entry, notify = true): void {
    settleItems(
      e,
      notify
        ? (item) => this.#deps.bus.emit('session.item', { sessionId: e.summary.id, op: 'replace', item })
        : undefined,
    );
    this.#syncRecent(e);
  }

  /* ---------------- sink: what a backend reports ---------------- */

  #sink(e: Entry): BackendSink {
    return {
      state: (state, statusLine) => {
        // Archived: late callbacks of the stopped CLI must not bring the session back to life.
        if (e.closing || e.summary.archived || e.summary.state === 'paused') return;
        this.#update(e, { state, statusLine });
      },
      item: (op, item) => {
        // Same as `state`: a stopped CLI's late output does not land in an archived or closing session.
        if (e.closing || e.summary.archived) return;
        const working = e.summary.state === 'running' || e.summary.state === 'waiting';
        // The CLI's own error line is news whatever the state: a turn that ended while a background
        // sub-agent still runs reads as idle, and the limit stops it all the same.
        const ownError =
          item.kind === 'system' &&
          item.level === 'error' &&
          item.code !== 'limit' &&
          !!e.live &&
          !e.starting &&
          e.summary.state !== 'paused';
        const mayPause =
          (e.summary.origin === 'hub' || !e.summary.parentId) &&
          !e.turnLimit?.resetsAt &&
          (working || ownError);
        // ACP streams cumulative text. Ignore old replies replayed by a starting session.
        if (
          (item.kind === 'agent' && !item.shortened && (e.live || mayPause)) ||
          (item.kind === 'system' && item.level === 'error' && (item.code !== 'limit' || mayPause))
        ) {
          const hit = parseUsageLimit(item.text);
          if (hit) {
            if (e.live) e.limitLive = e.live;
            if (mayPause && (!e.turnLimit || hit.resetsAt)) {
              this.#markLimit(e, hit);
              // No turn is open whose end would apply the pause: apply it now.
              if (!working) this.#update(e, { state: 'error', statusLine: 'limit reached' });
            }
            this.#usage?.(e.summary, { limitHit: hit });
          }
        }
        // The user logged in inside the CLI, and it goes on with its turn without starting a new one.
        // Before the item itself: the hub reads that one as proof that the login works.
        if (
          e.live &&
          e.summary.state === 'login-needed' &&
          (item.kind === 'agent' || item.kind === 'thought' || item.kind === 'tool') &&
          Date.parse(item.at) > Date.parse(e.summary.loginNeededAt ?? '')
        )
          this.#update(e, { state: 'running', statusLine: 'working' });
        this.#item(e, op, item);
      },
      toolCall: (call: ToolCall) =>
        this.#deps.bus.emit('toolcall.updated', { ...call, sessionId: e.summary.id }),
      isYolo: () => this.#modeOwner(e).summary.mode === 'yolo',
      permission: (req) => this.#approvals.add({ ...req, sessionId: e.summary.id }),
      permissionGone: (requestId, outcome) => this.#approvals.gone(requestId, outcome),
      subSession: (childExternalId, title, extra) => this.#subSession(e, childExternalId, title, extra),
      childSink: (childId) => this.#sink(this.#store.require(childId)),
      externalId: (id) => {
        const old = e.summary.externalId;
        if (old === id) return;
        if (old) e.formerExternalIds = [...new Set([...(e.formerExternalIds ?? []), old])];
        this.#update(e, { externalId: id });
      },
      usage: (raw) => this.#recordUsage(e, raw),
      info: ({ title, mode, model, models, effort, efforts, pendingRelaunch, ...left }) => {
        if (e.closing) return;
        this.#catalog.learn(e.summary.backend, models, efforts);
        const patch: Partial<SessionSummary> = {};
        if (model && model !== e.summary.model) patch.model = model;
        if (effort && effort !== e.summary.effort) patch.effort = effort;
        if (title?.trim() && !e.userTitle && title.trim() !== e.summary.title)
          patch.title = title.trim().slice(0, 120);
        // The CLI switched itself (plan approved, …). Yolo only ever comes from the user's confirm.
        if (mode && mode !== e.summary.mode && mode !== 'yolo') patch.mode = mode;
        if (pendingRelaunch !== undefined) {
          if (pendingRelaunch) patch.pendingRelaunch = pendingRelaunch;
          else if (e.summary.pendingRelaunch) patch.pendingRelaunch = undefined;
        }
        for (const key of ['background', 'lingering'] as const) {
          const n = left[key];
          if (n !== undefined && n !== (e.summary[key] ?? 0)) patch[key] = n || undefined;
        }
        if (left.scheduled !== undefined && left.scheduled !== !!e.summary.scheduled)
          patch.scheduled = left.scheduled || undefined;
        if (Object.keys(patch).length) this.#update(e, patch);
      },
      exited: (code, error) => this.#exited(e, code, error),
    };
  }

  #subSession(
    parent: Entry,
    childExternalId: string,
    title: string,
    extra?: { agentType?: string; model?: string; effort?: string },
  ): string {
    const existing = this.#store
      .all()
      .find((x) => x.summary.parentId === parent.summary.id && x.childExternalId === childExternalId);
    // The session is being put away: what its CLI still reports goes straight to the archive with it.
    const putAway = parent.closing || !!parent.summary.archived;
    if (existing) {
      if (putAway) return existing.summary.id;
      // Reported again: the CLI continued a sub-agent that had finished (and may be archived by now).
      const archived = !!existing.summary.archived;
      if (archived) {
        const { archived: _drop, ...rest } = existing.summary;
        existing.summary = rest;
      }
      if (archived || existing.summary.state !== 'running')
        this.#update(existing, { state: 'running', statusLine: 'own sub-agent' });
      return existing.summary.id;
    }
    const t = now();
    const summary: SessionSummary = {
      id: randomUUID(),
      repoId: parent.summary.repoId,
      ...(parent.summary.connectorScope ? { connectorScope: parent.summary.connectorScope } : {}),
      ...(parent.summary.taskRepoId ? { taskRepoId: parent.summary.taskRepoId } : {}),
      worktreePath: parent.summary.worktreePath,
      provider: parent.summary.provider,
      backend: parent.summary.backend,
      title,
      state: putAway ? 'done' : 'running',
      ...(putAway ? { archived: true } : {}),
      mode: parent.summary.mode,
      ...(extra?.model || parent.summary.model ? { model: extra?.model ?? parent.summary.model } : {}),
      ...(extra?.effort ? { effort: extra.effort } : {}),
      ...(extra?.agentType ? { agentType: extra.agentType } : {}),
      parentId: parent.summary.id,
      origin: 'subagent',
      depth: parent.summary.depth + 1,
      externalId: childExternalId,
      statusLine: 'own sub-agent',
      autoDelegate: false,
      createdAt: t,
      updatedAt: t,
    };
    const e: Entry = { summary, ...newTimeline(), childExternalId };
    this.#store.add(e);
    this.#deps.bus.emit('session.created', e.summary);
    this.#store.save(e);
    return summary.id;
  }

  #exited(e: Entry, code: number | null, error?: string): void {
    // The archive stopped this CLI on purpose (its exit can arrive after `closing` was cleared).
    if (e.summary.archived) return;
    e.live = undefined;
    if (e.closing) return;
    // It waited for a login and still does: the next start uses the new one.
    if (e.summary.state === 'login-needed') {
      this.#settleTools(e);
      if (hasTasks(e.summary)) this.#update(e, {}); // clears them
      this.#stopSubagents(e);
      return;
    }
    for (const p of this.permissions(e.summary.id)) this.#approvals.gone(p.id, 'cancelled');
    this.#settleTools(e);
    const label = PROVIDERS[e.summary.provider].label;
    this.#item(e, 'append', {
      kind: 'system',
      id: randomUUID(),
      at: now(),
      level: 'error',
      code: 'crashed',
      text: `${label} stopped unexpectedly${code !== null ? ` (exit ${code})` : ''}.${error ? `\n${error}` : ''}`,
    });
    if (e.summary.state !== 'paused')
      this.#update(e, { state: 'error', statusLine: `stopped${code !== null ? ` · exit ${code}` : ''}` });
    else if (hasTasks(e.summary)) this.#update(e, {}); // clears them
    this.#stopSubagents(e);
  }

  #stopSubagents(e: Entry): void {
    for (const child of this.list({ parentId: e.summary.id })) {
      const c = this.#store.get(child.id);
      if (!c?.childExternalId) continue;
      if (!['done', 'error', 'stopped'].includes(child.state)) {
        this.#settleTools(c);
        this.#update(c, { state: 'stopped', statusLine: 'parent stopped' });
      }
      this.#stopSubagents(c);
    }
  }

  /* ---------------- lifecycle ---------------- */

  #assertSlot(provider: ProviderId, hub: boolean, parentId?: string, restartingId?: string): void {
    const settings = this.#deps.settings.get();
    const scope = hub ? parentId : undefined;
    const cap =
      (scope ? this.#hubLimitFor?.(scope, `provider:${provider}`) : undefined) ??
      settings.providerConcurrency[provider];
    if (cap === undefined && !hub) return;
    const active = [...this.list({}), ...this.#handoffs].filter(
      (s) => s.id !== restartingId && providerSlotInUse(s),
    );
    const providerCount = active.filter((s) => s.provider === provider).length;
    if (cap !== undefined && providerCount >= cap) {
      const hint = hub ? HUB_LIMIT_RAISE_HINT : 'Close a session or archive a finished one to free a slot.';
      fail(
        'conflict',
        `${PROVIDERS[provider].label} session cap is full (${providerCount}/${cap}). ${hint}`,
        { code: 'provider-cap' },
      );
    }
    const hubCount = active.filter((s) => s.origin === 'hub').length;
    const activeCap =
      (scope ? this.#hubLimitFor?.(scope, 'globalSubagents') : undefined) ?? settings.hub.maxActive;
    if (hub && hubCount >= activeCap)
      fail(
        'conflict',
        `Global active sub-agent cap is full (${hubCount}/${activeCap}). ${HUB_LIMIT_RAISE_HINT}`,
      );
  }

  #assertRestartSlot(s: SessionSummary): void {
    this.#assertSlot(s.provider, s.origin === 'hub', s.parentId, s.id);
  }

  /** A paused or failed CLI may still be alive but no longer owns a slot. Claim it synchronously
   * before handing over work. A cold CLI claims its slot in #restart after the async checks. */
  #claimSlot(e: Entry): void {
    if (providerSlotInUse(e.summary)) return;
    if (!e.live && e.summary.state !== 'paused') return;
    this.#assertRestartSlot(e.summary);
    if (e.live) this.#update(e, { state: 'idle', usagePause: undefined, statusLine: 'your turn' });
  }

  async create(req: CreateSessionRequest): Promise<SessionSummary> {
    if (this.#stopping) fail('conflict', 'the app is shutting down');
    const { backendId, mode, effort } = await this.#catalog.select(req, this.#deps.settings.get());
    const source = req.parentId ?? req.handoffFromId;
    const from = source ? this.get(source) : undefined;
    const root =
      req.taskRepoId ??
      (from?.repoId === req.repoId ? taskRepo(from) : await mainTaskRepo(req.repoId, req.cwd));
    if (this.#stopping) fail('conflict', 'the app is shutting down');
    this.#assertSlot(req.provider, req.origin === 'hub', req.parentId);
    const parent = req.parentId ? this.#store.require(req.parentId) : undefined;
    if (parent?.closing) fail('conflict', 'The parent chat is closing.');
    if (parent?.summary.archived && req.origin === 'hub') fail('conflict', 'The parent chat is archived.');
    if (req.resumeExternalId && this.#erasing.has(`${backendId}:${req.resumeExternalId}`))
      fail('conflict', 'This conversation is being deleted');
    const t = now();
    // Resume can wrap an existing CLI conversation in a new Cadre chat, including a former /clear ID.
    const external = req.resumeExternalId;
    const resumed =
      external && !from
        ? this.list().find(
            (s) => s.connectorScope && s.backend === backendId && this.externalIds(s.id).includes(external),
          )
        : undefined;
    const connectorScope = req.connectorScope ?? from?.connectorScope ?? resumed?.connectorScope;
    const summary: SessionSummary = {
      id: randomUUID(),
      repoId: req.repoId,
      ...(connectorScope ? { connectorScope } : {}),
      ...(root !== req.repoId ? { taskRepoId: root } : {}),
      worktreePath: req.cwd,
      provider: req.provider,
      backend: backendId,
      title: req.title?.trim() || titleFrom(req.prompt),
      state: 'starting',
      mode,
      ...(req.model ? { model: req.model } : {}),
      ...(effort ? { effort } : {}),
      ...(req.parentId ? { parentId: req.parentId } : {}),
      ...(req.handoffFromId ? { handoffFromId: req.handoffFromId } : {}),
      origin: req.origin ?? 'user',
      depth: parent ? parent.summary.depth + 1 : 0,
      ...(req.resumeExternalId ? { externalId: req.resumeExternalId } : {}),
      statusLine: 'starting',
      autoDelegate: req.autoDelegate ?? false,
      createdAt: t,
      updatedAt: t,
    };
    const e: Entry = {
      summary,
      ...newTimeline(),
      ...(taskParent(summary) && !req.resumeExternalId && !req.handoffFromId
        ? { firstPrompt: true as const }
        : {}),
      ...(req.title?.trim() ? { userTitle: true } : {}),
    };
    if (
      this.#store.tasksAvailable &&
      req.handoffFromId &&
      from &&
      taskRepo(from) === root &&
      taskParent(summary) &&
      taskParent(from)
    ) {
      if (this.#store.require(from.id).closing) fail('conflict', 'This session is closing.');
      this.#handoffs.add(summary);
      try {
        await this.#tasks.linkHandoff(root, from.id, summary.id);
      } finally {
        this.#handoffs.delete(summary);
      }
      if (this.#stopping) fail('conflict', 'the app is shutting down');
    }
    if (req.taskStart) {
      // The board owner checks the same immutable card ID and revision again inside bindNew.
      const card = this.board(root).tasks[req.taskStart.taskId];
      if (card?.sourceUrl) {
        if (
          req.taskStart.externalMode !== mode ||
          req.mode !== mode ||
          !req.prompt?.trim() ||
          req.prompt.trim() === card.title.trim()
        )
          fail(
            'forbidden',
            'Review the external issue, write your own instructions and confirm permissions.',
          );
        summary.title = 'GitHub issue';
        e.userTitle = true;
      }
      summary.taskStartId = req.taskStart.clientSendId;
      this.#handoffs.add(summary);
      try {
        await this.#tasks.bindNew({
          ...req.taskStart,
          repoId: root,
          sessionId: summary.id,
          previousId: null,
          start: true,
        });
      } finally {
        this.#handoffs.delete(summary);
      }
      if (this.#stopping) fail('conflict', 'the app is shutting down');
    }
    this.#store.add(e);
    this.#deps.bus.emit('session.created', e.summary);
    if (mode === 'yolo')
      this.#system(e, 'warn', 'This session runs in Yolo: no tool approval prompts.', 'yolo-on');
    if (req.prompt) {
      const id = randomUUID();
      this.#item(e, 'append', {
        kind: 'user',
        id,
        at: t,
        text: req.prompt,
        ...(req.taskStart ? { clientSendId: req.taskStart.clientSendId } : {}),
        ...(req.prompt.trim() === '/task delete'
          ? {
              deleteTaskId: e.summary.task?.id,
              deleteTaskRevision: e.summary.taskRevision ?? 0,
              deleteTaskRepoId: e.summary.taskRepoId ?? e.summary.repoId,
            }
          : {}),
        source: 'desktop',
        delivery: 'queued',
      });
      e.pendingPrompts = [{ text: req.prompt, source: 'desktop', itemId: id }];
    }
    this.#store.save(e, true);
    // Start in the background: the RPC returns at once and the UI follows session.* events.
    void this.#launch(e, () => this.#start(e, req.resumeExternalId, Boolean(req.resumeExternalId)));
    return e.summary;
  }

  #trackProcessOperation(run: () => Promise<void>): Promise<void> {
    const operation = Promise.resolve()
      .then(run)
      .finally(() => this.#processOperations.delete(operation));
    this.#processOperations.add(operation);
    return operation;
  }

  #closeCli(live: BackendSession | undefined): Promise<void> {
    return live ? this.#trackProcessOperation(() => live.close()) : Promise.resolve();
  }

  /** Share one start across callers, and retain it through shutdown even if the session is removed. */
  #launch(e: Entry, start: () => Promise<void>): Promise<void> {
    if (e.starting) return e.starting;
    if (this.#stopping || e.closing) return Promise.resolve();
    e.starting = this.#trackProcessOperation(async () => {
      try {
        if (!this.#stopping && !e.closing) await start();
      } finally {
        e.starting = undefined;
        e.launched = false;
      }
    });
    return e.starting;
  }

  async #start(
    e: Entry,
    resumeExternalId?: string,
    replayHistory = false,
    signal?: AbortSignal,
  ): Promise<void> {
    const backend = this.#catalog.get(e.summary.backend);
    if (!backend) {
      this.#system(e, 'error', `Backend ${e.summary.backend} is not available.`, 'unavailable');
      this.#update(e, { state: 'error', statusLine: 'unavailable' });
      return;
    }
    // An explicit user prompt or Retry takes a session out of the archive.
    if (e.summary.archived) {
      const { archived: _drop, ...rest } = e.summary;
      e.summary = rest;
    }
    e.startError = undefined;
    e.limitLive = undefined;
    // `interruptedAt` stays until the CLI is up: a start the backend rejects can be recovered again (D56).
    this.#update(e, {
      state: 'starting',
      usagePause: undefined,
      statusLine: resumeExternalId ? 'resuming' : 'starting',
    });
    const stopped = () => e.closing || this.#stopping || signal?.aborted;
    try {
      const { mcpServers, guidance } = (await this.#integrations?.(e.summary.connectorScope)) ?? {
        mcpServers: [],
        guidance: '',
      };
      if (stopped()) return;
      const hub = this.#hub?.(e.summary) ?? null;
      e.launched = true;
      const live = await backend.start(
        {
          sessionId: e.summary.id,
          cwd: e.summary.worktreePath,
          mode: e.summary.mode,
          ...(e.summary.model ? { model: e.summary.model } : {}),
          ...(e.summary.effort ? { effort: e.summary.effort } : {}),
          ...(resumeExternalId ? { resumeExternalId, replayHistory } : {}),
          hub,
          mcpServers,
          env: (this.#deps.env ?? agentEnv)(),
        },
        this.#sink(e),
      );
      // The session no longer needs this CLI. It never acquired a live handle, so close it here.
      if (stopped()) {
        await this.#closeCli(live).catch((err) =>
          this.#deps.log.warn('close failed', { error: String(err) }),
        );
        return;
      }
      e.pluginGuidance = guidance;
      e.hubConnected = Boolean(hub);
      e.live = live;
      if (e.summary.interruptedAt) this.#update(e, { interruptedAt: undefined });
      if (!this.#delivery.sendPending(e) && !['waiting', 'running'].includes(e.summary.state))
        this.#update(e, { state: 'idle', statusLine: 'your turn' });
      this.#delivery.sendReports(e);
    } catch (err) {
      if (stopped()) return;
      const data =
        err instanceof RpcFailure ? (err.data as { code?: string; stderr?: string } | undefined) : undefined;
      const msg = err instanceof Error ? err.message : String(err);
      e.startError = msg;
      if (data?.code === 'auth-expired') this.#delivery.signedOut(e, msg);
      else {
        this.#system(
          e,
          'error',
          `${PROVIDERS[e.summary.provider].label} could not start: ${msg}${data?.stderr ? `\n${data.stderr}` : ''}`,
          data?.code === 'not-installed' ? 'not-installed' : 'crashed',
        );
        this.#update(e, { state: 'error', statusLine: 'could not start' });
      }
      this.#delivery.startFailed(e);
    }
  }

  async prompt(
    sessionId: string,
    text: string,
    from: PromptSource,
    images?: PromptImage[],
    background = false,
    clientSendId?: string,
    canDeliver?: PromptAuthority,
  ): Promise<void> {
    const e = this.#store.require(sessionId);
    if (e.closing && e.summary.archived) fail('conflict', 'This chat is being deleted.');
    const mode = background ? undefined : this.#deps.settings.get().whileWorking;
    const whileWorking = this.#canInterrupt(e) ? mode : mode && 'queue';
    const stop = e.promptStop;
    const stopped = () => e.promptStop !== stop;
    // A stopped session may start, but the live handle must confirm its mode before handoff.
    // Bind this send to the current revision, including time spent waiting for earlier appends.
    const revision = e.modeRevision;
    const authorized = canDeliver
      ? () => {
          if (this.#stopping || e.closing) return false;
          const may = canDeliver();
          if (may === 'full') return may;
          return (
            may &&
            !e.modeChange &&
            e.modeRevision === revision &&
            (!e.live || e.live.verifiedMode === e.summary.mode)
          );
        }
      : undefined;
    if (authorized && !authorized()) fail('forbidden', 'Send this message from the desktop.');
    const previous = e.acceptingPrompt;
    let recorded!: () => void;
    const inChat = new Promise<void>((resolve) => {
      recorded = resolve;
    });
    const next = Promise.resolve(previous).then(() =>
      this.#acceptPrompt(
        e,
        text,
        from,
        images,
        whileWorking,
        stopped,
        recorded,
        clientSendId,
        background,
        authorized,
      ),
    );
    // The next message waits until this one has its place in the chat, not for a CLI that has to start first.
    e.acceptingPrompt = Promise.race([inChat, next.catch(() => {})]);
    const accepting = e.acceptingPrompt;
    try {
      await next;
    } finally {
      if (e.acceptingPrompt === accepting) e.acceptingPrompt = undefined;
    }
  }

  #canInterrupt(e: Entry): boolean {
    return (
      e.summary.state === 'running' &&
      Boolean(e.live) &&
      !e.stopTimer &&
      !e.limitLive &&
      !e.rate &&
      !this.permissions(e.summary.id).length
    );
  }

  async #acceptPrompt(
    e: Entry,
    text: string,
    from: PromptSource,
    images: PromptImage[] | undefined,
    whileWorking: WhileWorking | undefined,
    stopped: () => boolean,
    recorded: () => void,
    clientSendId?: string,
    background = false,
    canDeliver?: PromptAuthority,
  ): Promise<void> {
    if (canDeliver && !canDeliver()) fail('forbidden', 'Send this message from the desktop.');
    if (e.childExternalId) fail('unsupported', 'a sub-agent cannot be prompted; message its parent');
    // Serialized with the previous append. A lost phone acknowledgement must not run a turn twice.
    if (clientSendId) {
      if (e.prunedSendIds?.includes(clientSendId)) return;
      const existing = e.items.find((item) => item.kind === 'user' && item.clientSendId === clientSendId);
      if (existing?.kind === 'user') {
        if (
          existing.source !== from ||
          existing.text !== text ||
          (existing.images?.length ?? 0) !== (images?.length ?? 0)
        )
          fail('conflict', 'This message ID is already in use.');
        this.#deps.bus.emit('session.item', { sessionId: e.summary.id, op: 'replace', item: existing });
        return;
      }
    }
    if (!stopped()) {
      // Refuse before closing a stale CLI or writing attachments. Delivery checks again after awaits.
      if (!providerSlotInUse(e.summary) && (e.live || e.summary.state === 'paused'))
        this.#assertRestartSlot(e.summary);
      if (!background && this.#recoverCheckout) await this.#prepareCheckout(e, stopped);
      e.inputAt = Date.now();
      e.hubStop = undefined;
      // A capacity conflict leaves the message unsent. Delivery keeps and retries other startup failures.
      await this.#freshCli(e).catch((err) => {
        if (err instanceof RpcFailure && err.code === 'conflict') throw err;
        this.#deps.log.warn('could not restart the CLI after a usage limit or sign-out', {
          error: String(err),
        });
      });
    }
    // A session created without a prompt (the draft sent images separately) is titled by its first message.
    if (!e.userTitle && e.summary.title === 'New session' && !e.items.some((i) => i.kind === 'user')) {
      const t = titleFrom(text);
      if (t !== 'New session') this.#update(e, { title: t });
    }
    await this.#delivery.prompt(e, text, from, {
      background,
      images,
      whileWorking: this.#canInterrupt(e) ? whileWorking : whileWorking && 'queue',
      stopped,
      recorded,
      canDeliver,
      clientSendId,
    });
  }

  /** A CLI can still be idle in a directory Git has removed. Retire that process before
   * the normal pending-prompt path resumes the same conversation in the new checkout. */
  async #prepareCheckout(e: Entry, cancelled: () => boolean) {
    const recover = this.#recoverCheckout;
    if (!recover || e.childExternalId) return;
    // The idle event can reach the user just before the start promise settles.
    if (e.starting && e.live) await e.starting;
    if (e.starting || ['running', 'waiting'].includes(e.summary.state)) return;
    const stopped = () => this.#stopping || !!e.closing || cancelled();
    e.recoveringCheckout ??= this.#trackProcessOperation(async () => {
      if (stopped()) return;
      const dir = await recover(e.summary, stopped);
      if (!dir) return;
      // If Stop or Archive won during git add, retain the new checkout but never start an agent.
      const old = e.live;
      e.live = undefined;
      e.limitLive = undefined;
      this.#update(e, { worktreePath: dir });
      this.#system(e, 'info', `The previous worktree was removed. Continuing in a fresh checkout at ${dir}.`);
      await Promise.all([this.#store.save(e, true), this.#closeCli(old)]);
    }).finally(() => {
      e.recoveringCheckout = undefined;
    });
    await e.recoveringCheckout;
    if (stopped()) fail('conflict', 'The chat was stopped while preparing its checkout.');
  }

  /** A message for an agent in the middle of a turn; false (and nothing sent) when it is not. Never wakes one. */
  async tellWorking(sessionId: string, text: string): Promise<boolean> {
    const e = this.#store.require(sessionId);
    const { state } = e.summary;
    if (!e.live || e.limitLive || (state !== 'running' && state !== 'waiting')) return false;
    await this.#delivery.prompt(e, text, 'desktop', { background: true });
    return true;
  }

  /**
   * A CLI that reported a usage limit can sit in its limit dialog for hours, and a message cannot be typed
   * into a dialog (the automatic resume was lost that way). One that was signed out can sit in its login
   * screen, or still hold the old sign-in. Before the next message it is closed and started
   * again with the same conversation. Only for a CLI that can resume, and never in the middle of a turn.
   * Rejects when the CLI may not start again (its backend is disabled, no free slot).
   */
  #freshCli(e: Entry, signal?: AbortSignal): Promise<void> {
    // One restart at a time; a message that arrives meanwhile waits behind the first, so the order holds.
    e.freshening ??= this.#refresh(e, signal).finally(() => {
      e.freshening = undefined;
    });
    return e.freshening;
  }

  async #refresh(e: Entry, signal?: AbortSignal): Promise<void> {
    const stale = e.limitLive ?? (e.summary.state === 'login-needed' ? e.live : undefined);
    if (!stale) return;
    if (stale !== e.live) {
      e.limitLive = undefined;
      return;
    }
    const inTurn = () => e.summary.state === 'running' || e.summary.state === 'waiting';
    if (e.starting || inTurn()) return;
    const info = await this.#catalog.info(e.summary.backend);
    // A turn may have begun while we asked: it is never cut off for this.
    if (e.live !== stale || e.starting || inTurn() || !e.summary.externalId || !info?.capabilities.resume)
      return;
    await this.#resume(e, signal, true);
  }

  async resumeParentAfterLimit(id: string): Promise<void> {
    const e = this.#store.get(id);
    if (this.#stopping || !e || e.closing || e.summary.parentId || e.summary.state !== 'paused') return;
    if (e.pendingPrompts?.length || e.pendingHub?.length) await this.retry(id);
    else await this.prompt(id, AUTO_RESUME_PROMPT, 'desktop', undefined, true);
  }

  async unsent(sessionId: string, itemId: string, action: 'send' | 'discard'): Promise<void> {
    const e = this.#store.require(sessionId);
    // As for any message after a limit or a sign-out: that CLI may sit in a dialog.
    if (action === 'send') {
      const stop = e.promptStop;
      await this.#prepareCheckout(e, () => stop !== e.promptStop);
      await this.#freshCli(e);
    }
    await this.#delivery.unsent(e, itemId, action);
  }

  /** session.retry: restart a stopped / crashed / signed-out session and resend the pending prompt. */
  async retry(sessionId: string, reason?: 'restart' | 'user'): Promise<SessionSummary> {
    const e = this.#store.require(sessionId);
    if (e.closing && e.summary.archived) fail('conflict', 'This chat is being deleted.');
    if (e.childExternalId) fail('unsupported', 'sub-agents are resumed with their parent');
    // One at a time: a second caller gets the first one's result, unless Stop called that one off.
    while (e.retrying) {
      if (!e.retrying.stop.signal.aborted) return e.retrying.done;
      await e.retrying.done.catch(() => {});
    }
    // Stop or Archive calls a start under way off again (#blockHub).
    const stop = new AbortController();
    const done = this.#retry(e, stop, reason).finally(() => {
      e.retrying = undefined;
    });
    e.retrying = { done, stop };
    return done;
  }

  async #retry(e: Entry, stop: AbortController, reason?: 'restart' | 'user'): Promise<SessionSummary> {
    e.hubStop = stop;
    const restart = reason === 'restart';
    if (reason === 'user') await this.#prepareCheckout(e, () => stop.signal.aborted);
    const neededLogin = e.summary.state === 'login-needed' || Boolean(e.loginUnfinished);
    e.loginRetry = neededLogin;
    e.loginUnfinished = neededLogin;
    const kept = Boolean(e.pendingPrompts?.length);
    // Only ask a CLI to continue if it has a conversation to restore.
    const continueTurn = restart && e.summary.interruptedAt && e.summary.externalId && !e.pendingHub?.length;
    if (e.live && e.live.isAlive?.() !== false) {
      // "Resume" after a limit or a sign-in: that CLI may sit in a dialog, so it is started again.
      await this.#freshCli(e, stop.signal);
      if (e.live && !stop.signal.aborted) {
        this.#claimSlot(e);
        this.#delivery.resend(e);
      }
    } else await this.#resume(e, stop.signal);
    if (e.pendingHub?.length) await this.#delivery.retryHub(e, stop.signal);
    // A resumed CLI already has the interrupted turn. A kept message starts work on its own.
    if (
      (neededLogin || continueTurn) &&
      !kept &&
      e.live &&
      !stop.signal.aborted &&
      ['idle', 'login-needed'].includes(e.summary.state)
    )
      await this.#delivery.prompt(
        e,
        neededLogin
          ? SIGNED_IN_PROMPT
          : 'The app restarted and interrupted your turn. Continue where you stopped.',
        'desktop',
        { background: true },
      );
    return e.summary;
  }

  /** Restart once even if multiple messages are waiting on the same CLI. */
  #resume(e: Entry, signal?: AbortSignal, recycle = false): Promise<void> {
    return this.#launch(e, () => this.#restart(e, signal, recycle));
  }

  async #restart(e: Entry, signal?: AbortSignal, recycle = false): Promise<void> {
    const info = await this.#catalog.info(e.summary.backend);
    if (signal?.aborted || e.closing || this.#stopping) return;
    // It went on by itself meanwhile (the user logged in inside the CLI): never cut that turn off.
    if (recycle && e.live && ['running', 'waiting'].includes(e.summary.state)) return;
    if (recycle || e.live?.isAlive?.() === false) {
      const old = e.live;
      // Preserve the retained CLI and its stale marker if another session took the slot.
      // Check again below because closing the old process can take time.
      if (old && !providerSlotInUse(e.summary)) this.#assertRestartSlot(e.summary);
      e.live = undefined;
      await this.#closeCli(old);
    }
    if (signal?.aborted || e.closing || this.#stopping) return;
    if (e.live) return;
    if (this.#deps.settings.get().backends[e.summary.backend]?.enabled === false)
      fail('unsupported', `${e.summary.backend} is disabled in Settings → Agents & models`);
    this.#assertRestartSlot(e.summary);
    const canResume = Boolean(e.summary.externalId && info?.capabilities.resume);
    if (e.summary.externalId && !canResume) {
      this.#system(
        e,
        'info',
        'This CLI cannot resume sessions: started a fresh one. Earlier context is not loaded.',
      );
    }
    await this.#start(e, canResume ? e.summary.externalId : undefined, false, signal);
  }

  async cancel(sessionId: string): Promise<void> {
    const e = this.#store.require(sessionId);
    e.promptStop = (e.promptStop ?? 0) + 1;
    if (e.summary.interruptedAt) this.#update(e, { interruptedAt: undefined });
    this.#blockHub(e, 'Session was stopped');
    if (['idle', 'error'].includes(e.summary.state) && e.pendingHub?.some((m) => m.kind === 'report'))
      this.#update(e, { statusLine: 'stopped' });
    e.turnLimit = undefined;
    if (
      e.summary.state === 'paused' ||
      e.summary.state === 'login-needed' ||
      (e.summary.state === 'error' && e.loginUnfinished)
    )
      this.#update(e, { state: 'stopped', usagePause: undefined, statusLine: 'stopped' });
    // A stopped session restored with a usage pause: a user stop ends its quota recovery as well.
    else if (e.summary.usagePause) this.#update(e, { usagePause: undefined });
    this.#delivery.cancelRetry(e);
    this.#delivery.cancelPending(e);
    if (e.childExternalId) {
      const parent = e.summary.parentId ? this.#store.get(e.summary.parentId) : undefined;
      if (!parent?.live?.cancelChild?.(e.childExternalId))
        fail('unsupported', 'this sub-agent cannot be cancelled on its own');
      return;
    }
    if (!e.live) {
      // Nothing to cancel but still shown as working (a turn that never reached the CLI): stop showing it.
      if (['starting', 'running', 'waiting'].includes(e.summary.state))
        this.#update(e, { state: 'idle', statusLine: 'stopped' });
      return;
    }
    const live = e.live;
    const busy = e.summary.state === 'running' || e.summary.state === 'waiting';
    if (!busy) {
      await live.cancel().catch(() => {});
      return;
    }
    if (e.stopTimer) return;

    // Arm the deadline before contacting the CLI. An idle/terminal state clears it for the next turn.
    e.stopTimer = setTimeout(() => {
      if (e.live !== live || e.closing) {
        e.stopTimer = undefined;
        return;
      }
      e.live = undefined;
      void this.#closeCli(live).catch(() => {});
      this.#settleTools(e);
      this.#stopSubagents(e);
      this.#system(
        e,
        'warn',
        `${PROVIDERS[e.summary.provider].label} did not stop, so it was shut down. Your next message starts it again.`,
        'stop-forced',
      );
      this.#update(e, { state: 'idle', statusLine: 'stopped' });
    }, STOP_GRACE_MS).unref();
    this.#update(e, { statusLine: 'stopping' });
    this.#system(e, 'info', 'You requested to stop this turn.', 'stopped');
    void live.cancel().catch(() => {});
  }

  /** Running CLIs with a known process id, for the memory guard. */
  processes(): { session: SessionSummary; pid: number }[] {
    return this.#store
      .all()
      .flatMap((e) => (e.live?.pid && !e.childExternalId ? [{ session: e.summary, pid: e.live.pid }] : []));
  }

  /**
   * Close an idle session's CLI to free its memory; the chat stays and the next message resumes it.
   * Only when nothing is lost by it: the CLI can resume, and no prompt, question or child is waiting on it.
   */
  async sleep(sessionId: string, note: string, minIdleMs = 0): Promise<boolean> {
    const e = this.#store.get(sessionId);
    const idle = () =>
      !!e?.live &&
      !e.starting &&
      !e.closing &&
      !this.#stopping &&
      e.summary.state === 'idle' &&
      !e.summary.archived &&
      !!e.summary.externalId &&
      // A monitor, command or scheduled prompt would end with the CLI.
      !hasTasks(e.summary) &&
      !e.pendingPrompts?.length &&
      !e.pendingHub?.some((p) => p.kind === 'report') &&
      // A message handed over a moment ago may still be on its way into the CLI.
      Date.now() - (e.inputAt ?? 0) > INPUT_QUIET_MS &&
      // Read again here: a turn may have ended since the caller measured the idle time.
      Date.now() - Date.parse(e.summary.updatedAt) >= minIdleMs &&
      this.permissions(sessionId).length === 0 &&
      !this.list({ parentId: sessionId }).some((c) => ['starting', 'running', 'waiting'].includes(c.state));
    if (!e || !idle()) return false;
    const info = await this.#catalog.info(e.summary.backend);
    if (!info?.capabilities.resume || !idle()) return false;
    if ((await e.live?.canSleep?.()) === false || !idle()) return false;
    const live = e.live;
    e.live = undefined;
    await this.#closeCli(live).catch((err) => this.#deps.log.warn('close failed', { error: String(err) }));
    // A message that arrived meanwhile has already started the CLI again: that status stands.
    if (e.live || e.starting || e.closing || this.#stopping) return true;
    this.#system(e, 'info', note, 'asleep');
    this.#update(e, { statusLine: 'asleep' });
    return true;
  }

  /** A note in the chat about what the memory guard saw or did. */
  memoryWarning(sessionId: string, text: string): void {
    const e = this.#store.get(sessionId);
    if (e && !e.closing && !e.summary.archived) this.#system(e, 'warn', text, 'memory');
  }

  /**
   * Close a working session's CLI because its processes use too much memory (D77). With `resume` the
   * caller sends a message next, which starts the CLI again with the same conversation: the session keeps
   * showing as working meanwhile, so nobody waiting on it takes the gap for the end of its turn. Without,
   * it is left stopped for the user. Only a CLI that can resume.
   */
  async haltForMemory(sessionId: string, note: string, resume: boolean): Promise<boolean | 'superseded'> {
    const e = this.#store.get(sessionId);
    const ok = () =>
      !!e?.live &&
      !e.starting &&
      !e.closing &&
      !this.#stopping &&
      !e.childExternalId &&
      !e.summary.archived &&
      !!e.summary.externalId;
    if (!e || !ok()) return false;
    const info = await this.#catalog.info(e.summary.backend);
    if (!info?.capabilities.resume || !ok()) return false;
    const live = e.live;
    e.live = undefined;
    if (e.stopTimer) clearTimeout(e.stopTimer);
    e.stopTimer = undefined;
    // Questions only the closed CLI could take an answer to.
    for (const p of this.permissions(sessionId)) this.#approvals.gone(p.id, 'cancelled');
    await this.#closeCli(live).catch((err) => this.#deps.log.warn('close failed', { error: String(err) }));
    // While the CLI was closing somebody else decided: a message started it again, or it was removed,
    // archived or stopped by the user, or its turn ended. The CLI is closed; there is nothing to continue.
    if (e.live || e.starting || e.closing || this.#stopping || e.summary.archived) return 'superseded';
    if (resume && e.summary.state !== 'running' && e.summary.state !== 'waiting') return 'superseded';
    this.#settleTools(e);
    this.#stopSubagents(e);
    this.#system(e, 'warn', note, 'memory');
    this.#update(e, resume ? { statusLine: 'restarting' } : { state: 'idle', statusLine: 'stopped' });
    return true;
  }

  externalIds(sessionId: string): string[] {
    const e = this.#store.get(sessionId);
    if (!e) return [];
    return [
      ...new Set([...(e.formerExternalIds ?? []), ...(e.summary.externalId ? [e.summary.externalId] : [])]),
    ];
  }

  erasing(backend: BackendId, ids: readonly string[]): () => void {
    const keys = ids.map((id) => `${backend}:${id}`);
    for (const key of keys) this.#erasing.add(key);
    return () => {
      for (const key of keys) this.#erasing.delete(key);
    };
  }

  async removeArchived(sessionId: string): Promise<string[]> {
    // Reserve the entire tree before task unlinking or file cleanup can yield to an unarchive.
    const root = this.#store.get(sessionId);
    if (!root) return [];
    const tree = [root];
    for (const entry of tree) {
      if (
        !entry.summary.archived ||
        entry.closing ||
        entry.acceptingPrompt ||
        entry.recoveringCheckout ||
        entry.starting
      )
        return [];
      for (const child of this.#store.all())
        if (child.summary.parentId === entry.summary.id) tree.push(child);
    }
    for (const entry of tree) entry.closing = true;
    try {
      await this.close(sessionId);
      return tree.map((e) => e.summary.id).filter((id) => !this.#store.get(id));
    } finally {
      for (const entry of tree) if (this.#store.get(entry.summary.id)) entry.closing = false;
    }
  }

  async close(sessionId: string): Promise<void> {
    const e = this.#store.require(sessionId);
    // Before any await: a start that settles meanwhile closes its own CLI (#start).
    e.closing = true;
    if (this.#store.tasksAvailable && taskParent(e.summary)) {
      try {
        await this.#tasks.unlink(e.summary);
      } catch (err) {
        e.closing = false;
        throw err;
      }
    }
    this.#blockHub(e, 'Session was closed');
    for (const child of this.list({ parentId: sessionId })) await this.close(child.id).catch(() => {});
    if (e.stopTimer) clearTimeout(e.stopTimer);
    e.stopTimer = undefined;
    this.#delivery.stopRetry(e);
    this.#approvals.cancel(sessionId);
    const live = e.live;
    e.live = undefined;
    await this.#closeCli(live).catch((err) => this.#deps.log.warn('close failed', { error: String(err) }));
    await this.#store.remove(sessionId);
    await removeImages(this.#deps.dataDir, sessionId).catch(() => {});
    await removePastes(this.#deps.dataDir, sessionId).catch(() => {});
    this.#deps.bus.emit('session.removed', { sessionId });
    this.#waiters.notify();
  }

  async archive(sessionId: string, archived: boolean): Promise<SessionSummary> {
    const e = this.#store.require(sessionId);
    if (e.closing && e.summary.archived) fail('conflict', 'This chat is being deleted.');
    if (!archived) {
      if (!e.summary.archived) return e.summary;
      const { archived: _drop, ...rest } = e.summary;
      e.summary = rest;
      e.hubStop = undefined;
      this.#update(e, { statusLine: e.live ? e.summary.statusLine : 'unarchived' });
      return e.summary;
    }
    this.#blockHub(e, 'Session is archived');
    if (e.recoveringCheckout) {
      e.promptStop = (e.promptStop ?? 0) + 1;
      await e.recoveringCheckout.catch(() => {});
    }
    if (e.summary.autoResumeAt) this.#update(e, { autoResumeAt: undefined });
    await this.#archiveChildren(sessionId);
    if (e.summary.archived) return e.summary;
    this.#delivery.stopRetry(e);
    this.#approvals.cancel(sessionId);
    // CLI sub-agents have no process of their own: their root's CLI is stopped above or stays as is.
    // `closing` keeps the exit from reading as a crash and makes a start under way close its CLI; the entry stays.
    e.closing = true;
    try {
      await e.starting?.catch(() => {});
      const live = e.live;
      e.live = undefined;
      await this.#closeCli(live).catch((err) =>
        this.#deps.log.warn('archive: close failed', { error: String(err) }),
      );
    } finally {
      e.closing = false;
    }
    this.#settleTools(e);
    this.#update(e, {
      archived: true,
      state: 'done',
      usagePause: undefined,
      interruptedAt: undefined,
      statusLine: 'archived',
    });
    // Again: its CLI may have started or resumed one while it was being stopped.
    await this.#archiveChildren(sessionId);
    return e.summary;
  }

  async #archiveChildren(parentId: string): Promise<void> {
    for (const child of this.list({ parentId })) {
      await this.archive(child.id, true).catch((err) =>
        this.#deps.log.warn('archive: a child stayed', { id: child.id, error: String(err) }),
      );
    }
  }

  /** The session whose CLI runs `e`: at any depth, the CLI's own sub-agents have no mode of their own. */
  #modeOwner(e: Entry): Entry {
    let owner = e;
    while (owner.childExternalId && owner.summary.parentId) {
      const parent = this.#store.get(owner.summary.parentId);
      if (!parent) break;
      owner = parent;
    }
    return owner;
  }

  async setMode(
    sessionId: string,
    mode: ApprovalMode,
    opts: { confirmYolo?: boolean } & RelaunchOpts = {},
  ): Promise<SessionSummary> {
    const e = this.#store.require(sessionId);
    if (mode === 'yolo' && !opts.confirmYolo) fail('forbidden', 'switching to yolo needs confirmYolo');
    if (e.childExternalId) fail('unsupported', "a sub-agent follows its parent's mode");
    // Close admission synchronously, before waiting for startup, the catalog or another switch.
    const change = Promise.resolve(e.modeChange)
      .catch(() => {})
      .then(() => this.#applyMode(e, mode, opts));
    e.modeChange = change;
    e.modeRevision = (e.modeRevision ?? 0) + 1;
    this.#delivery.cancelConnect(e);
    try {
      return await change;
    } finally {
      if (e.modeChange === change) delete e.modeChange;
    }
  }

  async #applyMode(e: Entry, mode: ApprovalMode, opts: RelaunchOpts): Promise<SessionSummary> {
    const info = await this.#catalog.info(e.summary.backend);
    // A starting backend already captured its launch mode. Wait until it can apply this change.
    if (e.starting) await e.starting;
    const live = e.live;
    if (this.#stopping || e.closing || this.#store.get(e.summary.id) !== e)
      fail('conflict', 'The session closed during the mode change.');
    if (
      e.summary.mode === mode &&
      (!live || !('verifiedMode' in live) || live.verifiedMode === mode) &&
      !(opts.force && e.summary.pendingRelaunch?.reason === 'mode')
    )
      return e.summary;
    const row = info?.modes.find((m) => m.mode === mode);
    if (row && row.native === null) fail('unsupported', row.note ?? 'mode not available for this agent');
    if (live) {
      await live.setMode(mode, opts);
      if (this.#stopping || e.closing || e.live !== live)
        fail('conflict', 'The session closed during the mode change.');
    }
    const prev = e.summary.mode;
    this.#update(e, { mode });
    if (mode === 'yolo') this.#system(e, 'warn', 'You switched this session to Yolo.', 'yolo-on');
    else if (prev === 'yolo') this.#system(e, 'info', 'You switched this session out of Yolo.', 'yolo-off');
    for (const c of this.#store.all())
      if (c !== e && c.childExternalId && this.#modeOwner(c) === e) this.#update(c, { mode });
    return e.summary;
  }

  setAutoDelegate(sessionId: string, enabled: boolean): SessionSummary {
    const e = this.#store.require(sessionId);
    this.#update(e, { autoDelegate: enabled });
    return e.summary;
  }

  // Keep the registry contract shared by hub tools and RPCs. SessionTasks owns the write and event order.
  setTaskOffer(sessionId: string, offer: HubToolInput<'offer_task'> | undefined) {
    return this.#tasks.setTaskOffer(sessionId, offer);
  }

  dismissTaskOffer(sessionId: string, offerId: string) {
    return this.#tasks.dismissTaskOffer(sessionId, offerId);
  }

  board(repo: string) {
    return this.#tasks.board(repo);
  }
  createBoardTask(p: ParsedParams<'session.createBoardTask'>, guard?: () => void) {
    return this.#tasks.createBoardTask(p, guard);
  }
  changeBoard(p: ParsedParams<'session.changeBoard'>, guard?: () => void) {
    return this.#tasks.changeBoard(p, guard);
  }
  bindTask(p: ParsedParams<'session.bindTask'>) {
    return this.#tasks.bindTask(p);
  }
  listTasks() {
    return this.#tasks.listTasks();
  }

  archiveTask(repoId: string, revision: number, taskId?: string) {
    return this.#tasks.archiveTask(repoId, revision, taskId);
  }

  deleteArchivedTasks(tasks: ParsedParams<'session.deleteArchivedTasks'>['tasks']) {
    return this.#tasks.deleteArchivedTasks(tasks);
  }

  restoreTask(repoId: string, revision: number, taskId?: string, guard?: () => void) {
    return this.#tasks.restoreTask(repoId, revision, taskId, guard);
  }

  getRepoTask(sessionId: string) {
    return this.#tasks.getRepoTask(sessionId);
  }

  updateRepoTask(
    sessionId: string,
    revision: number,
    changes: Pick<SessionTask, 'title' | 'criteria' | 'completed'> | null,
    options?: { user?: boolean; taskId?: string; check?: () => void },
  ) {
    return this.#tasks.updateRepoTask(sessionId, revision, changes, options);
  }

  setTask(params: ParsedParams<'session.setTask'>) {
    return this.#tasks.setTask(params);
  }

  waitFor(
    sessionId: string,
    states: SessionState[],
    opts: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<SessionSummary> {
    return this.#waiters.waitFor(sessionId, states, opts);
  }

  /* ---------------- hub hooks ---------------- */

  async deliverHubMessage(msg: HubDelivery): Promise<HubDeliveryResult> {
    const to = this.#store.require(msg.toSessionId);
    if (msg.deliver !== false) to.inputAt = Date.now();
    const from = this.#store.require(msg.fromSessionId);
    const item: ChatItem = {
      kind: 'hub',
      id: randomUUID(),
      at: now(),
      direction: msg.direction,
      fromSessionId: msg.fromSessionId,
      toSessionId: msg.toSessionId,
      text: msg.text,
      untrusted: true,
    };
    // The same message again with nothing in between is a retry of a delivery that did not start (restart
    // recovery does that): the chat keeps the one card instead of showing the message twice.
    // Notes about the failed start may sit after it; anything else means the first one did arrive.
    const last = to.items.findLast((i) => i.kind !== 'system');
    const retry =
      last?.kind === 'hub' &&
      last.direction === msg.direction &&
      last.fromSessionId === msg.fromSessionId &&
      last.toSessionId === msg.toSessionId &&
      last.text === msg.text;
    if (!retry) {
      this.#item(to, 'append', item);
      // Keep outgoing peer messages in the sender's history too, without prompting it.
      if (from !== to) this.#item(from, 'append', { ...item, id: randomUUID() });
      this.#deps.bus.emit('hub.message', {
        id: item.id,
        fromSessionId: msg.fromSessionId,
        toSessionId: msg.toSessionId,
        kind: msg.direction,
        text: msg.text,
        at: item.at,
      });
    }
    if (this.#stopping || to.closing)
      return {
        delivered: false,
        started: false,
        state: to.summary.state,
        reason: 'Session is shutting down',
      };
    const wrap = msg.direction === 'task' ? taskEnvelope : hubEnvelope;
    const result = await this.#delivery.hub(
      to,
      msg,
      msg.resumeAfterLimit ? msg.text : wrap(from.summary, msg.text),
    );
    if (result.started && msg.resumeAfterLimit && to.pendingHub?.length && to.hubStop)
      await this.#delivery.retryHub(to, to.hubStop.signal);
    return result;
  }

  /**
   * Hub: a spawned child's first turn never started. Stop its CLI cleanly (no crash card), start a
   * fresh one in the same worktree and hand it the same task: the TASK item is already in the chat.
   */
  async relaunchHubTask(msg: HubDelivery): Promise<HubPromptResult> {
    const to = this.#store.require(msg.toSessionId);
    const from = this.#store.require(msg.fromSessionId);
    const gone = (): HubPromptResult => ({
      delivered: false,
      started: false,
      state: to.summary.state,
      reason: 'Session is shutting down',
    });
    if (this.#stopping || to.closing) return gone();
    to.hubStop = undefined;
    this.#delivery.stopRetry(to);
    await to.starting?.catch(() => {});
    const old = to.live;
    to.live = undefined;
    await this.#closeCli(old).catch((err) =>
      this.#deps.log.warn('relaunch: close failed', { error: String(err) }),
    );
    if (this.#stopping || to.closing) return gone();
    await this.#launch(to, () => {
      // A failed child may have released its slot while the hub was checking its first turn.
      this.#assertRestartSlot(to.summary);
      // A fresh CLI-side session: the silent one may have half-received the task.
      return this.#start(to);
    });
    if (this.#stopping || to.closing) return gone();
    return this.#delivery.hub(to, msg, taskEnvelope(from.summary, msg.text), { resume: false });
  }

  /**
   * Hub: a spawned child never started its task. Say why in the row and in the chat at once (a
   * parent's `wait` must see the failed state and the report together), then stop its CLI.
   */
  async markStartFailed(sessionId: string, reason: string): Promise<void> {
    const e = this.#store.require(sessionId);
    this.#blockHub(e, 'The task never started');
    this.#delivery.stopRetry(e);
    this.#approvals.cancel(sessionId);
    const live = e.live;
    e.live = undefined;
    // `closing` keeps the exit of the CLI being stopped from reading as a crash, and stops a start under way.
    e.closing = true;
    this.#settleTools(e);
    this.#system(e, 'error', `This session never started its task: ${reason}`, 'start-failed');
    this.#update(e, { state: 'error', statusLine: `never started · ${reason}` });
    try {
      await this.#closeCli(live).catch((err) => this.#deps.log.warn('close failed', { error: String(err) }));
      await e.starting?.catch(() => {});
    } finally {
      e.closing = false;
    }
  }

  pauseForLimit(sessionId: string): SessionSummary {
    const e = this.#store.require(sessionId);
    if (e.summary.usagePause) {
      if (e.summary.state !== 'paused')
        this.#update(e, { state: 'paused', statusLine: limitStatus(e.summary.usagePause) });
      return e.summary;
    }
    let reported = this.#providerUsage.get(e.summary.provider)?.limitHit;
    if (!reported) {
      for (const item of [...e.items].reverse()) {
        if (item.kind !== 'system' || item.code !== 'limit') continue;
        reported = parseUsageLimit(item.text) ?? undefined;
        if (reported) break;
      }
    }
    this.#markLimit(e, reported ?? { windowId: 'session' });
    this.#update(e, { state: 'error', statusLine: 'limit reached' });
    return e.summary;
  }

  #blockHub(e: Entry, reason: string): void {
    e.hubStop ??= new AbortController();
    e.hubStop.abort(new Error(reason));
    e.retrying?.stop.abort(new Error(reason));
  }

  #recordUsage(e: Entry, raw: unknown): void {
    if (e.summary.origin === 'hub' || !e.summary.parentId) {
      const hit = readAcpUsage(raw, e.summary.backend)?.limitHit;
      if (hit && !e.closing && !e.summary.archived) {
        const { state, usagePause } = e.summary;
        if (['running', 'waiting'].includes(state) || (!e.summary.parentId && state === 'starting')) {
          if (!e.turnLimit?.resetsAt || hit.resetsAt) this.#markLimit(e, hit);
        } else if (!e.summary.parentId && state === 'paused' && !usagePause?.resetsAt && hit.resetsAt) {
          const { windowId, resetsAt } = hit;
          this.#update(e, this.#limitPause(e, { windowId, resetsAt, at: usagePause?.at ?? now() }));
        }
      }
    }
    this.#usage?.(e.summary, raw);
  }

  #markLimit(e: Entry, hit: NonNullable<ProviderUsage['limitHit']>): void {
    const { windowId, resetsAt } = hit;
    e.turnLimit = { windowId, ...(resetsAt ? { resetsAt } : {}), at: now() };
  }

  #limitPause(e: Entry, limit: NonNullable<SessionSummary['usagePause']>): Partial<SessionSummary> {
    if (e.summary.parentId) return { state: 'paused', usagePause: limit, statusLine: limitStatus(limit) };
    const reported = this.#providerUsage
      .get(e.summary.provider)
      ?.windows.find((w) => w.id === limit.windowId)?.resetsAt;
    const resetsAt = limit.resetsAt ?? reported;
    const reset = Date.parse(resetsAt ?? '');
    const usagePause = Number.isFinite(reset) && resetsAt ? { ...limit, resetsAt } : limit;
    const at =
      reset > Date.parse(limit.at) ? new Date(reset + AUTO_RESUME_DELAY_MS).toISOString() : undefined;
    return {
      state: 'paused',
      usagePause,
      statusLine: limitStatus(usagePause),
      autoResumeAt: e.lastParentResumeAt === at ? undefined : at,
    };
  }

  observeUsage(usage: ProviderUsage): void {
    this.#providerUsage.set(usage.provider, usage);
    if (!usage.limitHit) return;
    for (const e of this.#store.all()) {
      if (
        e.summary.provider === usage.provider &&
        e.summary.origin === 'hub' &&
        (e.summary.state === 'running' || e.summary.state === 'waiting') &&
        (!e.turnLimit || (!e.turnLimit.resetsAt && usage.limitHit.resetsAt))
      )
        this.#markLimit(e, usage.limitHit);
    }
  }

  setHubLauncher(fn: (session: SessionSummary) => HubLaunch | null): void {
    this.#hub = fn;
  }

  setCheckoutRecovery(recover: CheckoutRecovery) {
    this.#recoverCheckout = recover;
  }
  setIntegrations(fn: ReadIntegrations): void {
    this.#integrations = fn;
  }

  setUsageListener(fn: (session: SessionSummary, raw: unknown) => void): void {
    this.#usage = fn;
  }

  setHubLimitReader(read: HubLimitFor): void {
    this.#hubLimitFor = read;
  }

  /* ---------------- approvals ---------------- */

  addHubQuestion(request: PermissionRequest): void {
    const e = this.#store.require(request.sessionId);
    if (e.closing || e.summary.archived) fail('conflict', 'the session is closing');
    this.#approvals.add(request);
  }

  resolveHubQuestion(requestId: string, by?: PromptSource, optionId?: string): void {
    this.#approvals.resolveHubQuestion(requestId, by, optionId);
  }

  permissions(sessionId?: string): PermissionRequest[] {
    return this.#approvals.list(sessionId);
  }

  async respondPermission(
    requestId: string,
    optionId: string,
    by: PromptSource | 'agent',
    note = false,
    answers?: QuestionAnswers,
  ): Promise<void> {
    const p = this.#approvals.open(requestId, optionId);
    // Answer goes to the backend that owns the session (sub-agents: their root's backend).
    let owner = this.#store.require(p.sessionId);
    while (owner.childExternalId && owner.summary.parentId)
      owner = this.#store.require(owner.summary.parentId);
    if (!owner.live) {
      this.#approvals.drop(requestId);
      return fail('conflict', 'the agent is no longer running');
    }
    await owner.live.respond(requestId, optionId, answers);
    this.#approvals.answered(p, optionId, by);
    const opt = p.options.find((o) => o.id === optionId);
    const asker = this.#store.require(p.sessionId);
    const who = PROVIDERS[asker.summary.provider].label;
    if (p.questions && opt?.kind.startsWith('reject')) {
      this.#system(
        asker,
        'info',
        `You skipped ${who}’s ${p.questions.length > 1 ? 'questions' : 'question'}`,
        'denied',
      );
    } else if (opt?.kind.startsWith('reject')) {
      // The denial is part of the conversation: say what was denied and whether a note is expected.
      this.#system(
        asker,
        'info',
        by === 'agent'
          ? `The orchestrating session denied ${p.title}`
          : note
            ? `You denied ${p.title} · tell ${who} why (optional)`
            : `You denied ${p.title}`,
        note ? 'denied-note' : 'denied',
      );
    }
    if (by === 'agent' && opt && !opt.kind.startsWith('reject'))
      this.#system(asker, 'info', `The orchestrating session allowed ${p.title}`, 'allowed-by-agent');
    if (opt && this.permissions(p.sessionId).length === 0 && asker.summary.state === 'waiting') {
      this.#update(asker, {
        state: 'running',
        statusLine: opt.kind.startsWith('reject') ? 'denied · continuing' : 'working',
      });
    }
  }

  async answerQuestion(requestId: string, answers: QuestionAnswers, by: PromptSource): Promise<void> {
    const p = this.#approvals.list().find((r) => r.id === requestId);
    if (!p) return fail('not_found', 'this request was already answered');
    const submit = p.questions ? p.options.find((o) => o.kind === 'allow_once') : undefined;
    if (!submit) return fail('bad_request', 'not a question');
    await this.respondPermission(requestId, submit.id, by, false, answers);
  }

  /* ---------------- revert (ag-revert) ---------------- */

  async revertEdit(sessionId: string, toolCallId: string): Promise<GitOpResult> {
    const e = this.#store.require(sessionId);
    const item = e.items.find((it) => it.kind === 'tool' && it.toolCall.id === toolCallId);
    if (item?.kind !== 'tool') return fail('not_found', 'no such tool call');
    const { call, files } = await revertToolCall(e.summary.worktreePath, item.toolCall);
    this.#item(e, 'replace', { ...item, toolCall: call });
    this.#deps.bus.emit('toolcall.updated', call);
    const list = files.join(', ');
    this.#system(e, 'info', `You reverted the edit to ${list}.`, 'reverted');
    this.#delivery.note(
      e,
      `Note from the user: your edit to ${list} (tool call ${toolCallId}) was reverted.`,
    );
    return { ok: true, command: `revert agent edit · ${list}`, stdout: '', stderr: '', exitCode: 0 };
  }

  /* ---------------- shutdown (D14) ---------------- */

  async stopAll(): Promise<void> {
    this.#stopping = true;
    for (const e of this.#store.all()) this.#blockHub(e, 'Daemon is shutting down');
    // Starts under way too: each closes its CLI when it settles (#start), and is awaited here.
    const live = this.#store.all().filter((e) => e.live || e.starting);
    await Promise.all(
      live.map(async (e) => {
        e.closing = true;
        this.#delivery.stopRetry(e);
        if (e.stopTimer) clearTimeout(e.stopTimer);
        e.stopTimer = undefined;
        await e.starting?.catch(() => {});
        const cli = e.live;
        e.live = undefined;
        await this.#closeCli(cli).catch(() => {});
        this.#settleTools(e);
        if (e.summary.state === 'starting' && e.loginRetry) {
          // Quit while it was being started after a login: it waits for that again after the restart.
          e.summary = {
            ...e.summary,
            state: 'login-needed',
            statusLine: 'login needed',
            loginNeededAt: now(),
            updatedAt: now(),
          };
        } else if (e.summary.state !== 'paused' && e.summary.state !== 'login-needed') {
          const interrupted =
            wasWorking(e) && e.summary.statusLine !== 'stopping' && e.summary.statusLine !== 'stopped';
          const usagePause = e.turnLimit ?? e.summary.usagePause;
          // A top-level session that reported a limit before its turn ended: saved as the pause it would have
          // become, with its reset deadline, so the timed resume (D55) picks it up after the restart.
          e.summary =
            usagePause && !e.summary.parentId
              ? {
                  ...e.summary,
                  ...this.#limitPause(e, usagePause),
                  waitingAt: undefined,
                  interruptedAt: undefined,
                  updatedAt: now(),
                }
              : {
                  ...e.summary,
                  state: 'stopped',
                  statusLine: 'app closed',
                  waitingAt: undefined,
                  inactiveAt: new Date(inactiveSince(e.summary) ?? Date.now()).toISOString(),
                  interruptedAt: interrupted ? (e.summary.interruptedAt ?? now()) : undefined,
                  ...(usagePause ? { usagePause } : {}),
                  updatedAt: now(),
                };
          e.turnLimit = undefined;
        }
      }),
    );
    // Archive, removal and forced stops can leave process operations outside the live session list.
    await Promise.allSettled(this.#processOperations);
    for (const e of this.#store.all()) if (e.closing) this.#store.save(e);
    await this.#store.flush();
  }
}
