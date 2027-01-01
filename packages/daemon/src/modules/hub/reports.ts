import { EventEmitter } from 'node:events';
import {
  type ChildPermission,
  type HubToolInput,
  PROVIDERS,
  type SessionState,
  type SessionSummary,
  type WaitPermissionsResult,
  type WaitSessionResult,
} from '@aieditor/shared';
import { hubEnvelope } from '../sessions/registry.ts';
import { HubToolError } from './error.ts';
import { childPermissions, loginNeeded } from './queries.ts';
import type { HubDeps } from './service.ts';
import { lastReply } from './transcript.ts';

export const DONE_STATES: SessionState[] = ['done', 'error', 'stopped'];
const ALL_STATES: SessionState[] = [
  'starting',
  'running',
  'waiting',
  'idle',
  'done',
  'error',
  'stopped',
  'paused',
  'login-needed',
];

function permissionNotice(child: SessionSummary, p: ChildPermission): string {
  return [
    'Hub notice: a child session needs permission to continue.',
    `request_id: ${p.request_id}`,
    `session: ${child.title} (${child.id})`,
    `title: ${p.title}`,
    `kind: ${p.kind}`,
    `detail: ${JSON.stringify(p.detail)}`,
    'options:',
    ...p.options.map((o) => `- ${o.id} (${o.kind}): ${o.label}`),
    `Answer with answer_permission using request_id "${p.request_id}" and one of the option ids above.`,
  ].join('\n');
}

/**
 * Owner of hub children's turns and reports: which children finished, turn tracking (automatic last-reply
 * report, auto-archive of hub children and CLI sub-agents), reports held for a parent's `wait`, and the
 * wake-ups of those waits. A report is queued for a waiting parent in the same tick it is recorded, so a
 * report reaches the parent exactly once: through `wait` or as a prompt.
 */
export class HubReports {
  readonly #d: HubDeps;
  /** Children that sent their final report or ended their task turn (no longer count as running). */
  readonly #finished = new Set<string>();
  /** Last state seen per hub child, to tell a new turn (idle → running) from the same one. */
  readonly #lastState = new Map<string, SessionState>();
  /** Last state of each hub child apart from `starting`: a CLI that starts again is not yet a turn. */
  readonly #turnState = new Map<string, SessionState>();
  /** Last state seen per session, to spot the end of a parent's turn (sub-agent auto-archive). */
  readonly #subPrev = new Map<string, SessionState>();
  /** Hub children that worked (running / waiting) since they last went idle. */
  readonly #worked = new Set<string>();
  /** Children with a final report this turn: the turn's end archives them without a second report. */
  readonly #reportedThisTurn = new Set<string>();
  /** Reports waiting to be picked up by the parent's `wait`, per child. */
  readonly #resumed = new Map<string, SessionSummary>();
  readonly #reports = new Map<string, string[]>();
  /** Active `wait` calls per `${caller}>${target}` (`*` for an all-child permission wait). */
  readonly #waiting = new Map<string, number>();
  /** Permission requests already offered through a prompt or a wait, to avoid a second prompt. */
  readonly #permissionNotices = new Map<string, string>();
  readonly #changed = new EventEmitter();
  readonly #running: (parentId: string) => number;
  readonly #sessionFinished: (sessionId: string) => void;
  readonly #slotsChanged: (refreshCardsFor?: string) => void;
  /** The hub is still checking whether this child's first turn starts: it is not idle yet. */
  readonly #verifying: (sessionId: string) => boolean;

  constructor(
    deps: HubDeps,
    running: (parentId: string) => number,
    slotsChanged: (refreshCardsFor?: string) => void,
    sessionFinished: (sessionId: string) => void,
    verifying: (sessionId: string) => boolean = () => false,
  ) {
    this.#d = deps;
    this.#running = running;
    this.#slotsChanged = slotsChanged;
    this.#sessionFinished = sessionFinished;
    this.#verifying = verifying;
    this.#changed.setMaxListeners(0);
  }

  get finished(): ReadonlySet<string> {
    return this.#finished;
  }

  /** Bus `session.created` / `session.updated`. */
  sessionChanged(s: SessionSummary) {
    if (s.origin === 'hub' && s.parentId) this.#trackTurn(s, this.#verifying(s.id));
    this.#trackSubagents(s);
    this.#changed.emit('session', s.id);
    if (DONE_STATES.includes(s.state) || s.state === 'paused' || s.state === 'login-needed' || s.archived)
      this.#slotsChanged(s.parentId);
    // A parent that was busy when a child asked: tell it once its turn ends.
    if (s.state === 'idle' && !s.archived)
      for (const p of childPermissions(this.#d, s)) this.permissionRequested(p.session_id, p.request_id);
  }

  async report(caller: SessionSummary, input: HubToolInput<'report_to_parent'>) {
    if (!caller.parentId || caller.origin !== 'hub') {
      throw new HubToolError(
        'this session was not started through the hub, so it has no parent to report to',
      );
    }
    const parent = this.#d.sessions.get(caller.parentId);
    if (!parent) throw new HubToolError('the parent session is gone');
    const done = input.done ?? true;
    if (done) this.#reportedThisTurn.add(caller.id);
    const result = await this.#sendReport(caller, parent, input.text, done);
    return { ...result, parent_id: parent.id };
  }

  /**
   * `prompt: false` records the notice for the parent (a later `wait` returns it) without starting a turn.
   * Never rejects; false when the parent did not get it.
   */
  notice(child: SessionSummary, text: string, resumed = false, prompt = true): Promise<boolean> {
    const parent = child.parentId ? this.#d.sessions.get(child.parentId) : undefined;
    if (resumed) {
      this.#resumed.set(child.id, child);
      this.#changed.emit('session', child.id);
    }
    if (!parent) return Promise.resolve(false);
    return this.#sendReport(child, parent, text, false, prompt).then(
      (r) => r.delivered || !!r.queued,
      (error: unknown) => {
        this.#d.log.warn('hub notice failed', { child: child.id, error: String(error) });
        return false;
      },
    );
  }

  /** One notice about several children of a parent, through an active wait when possible. Result as in `notice`. */
  noticeForChildren(children: SessionSummary[], text: string): Promise<boolean> {
    const child = children.find((c) => this.#waiting.has(`${c.parentId}>${c.id}`)) ?? children[0];
    return child ? this.notice(child, text) : Promise.resolve(false);
  }

  /** Wake every wait of the parent; prompt it only when it has no active turn or wait to carry the request. */
  permissionRequested(sessionId: string, requestId: string): void {
    if (this.#permissionNotices.has(requestId)) return;
    const child = this.#d.sessions.get(sessionId);
    const parent = child?.parentId ? this.#d.sessions.get(child.parentId) : undefined;
    if (!child || !parent) return;
    const permission = childPermissions(this.#d, parent).find((p) => p.request_id === requestId);
    if (!permission) return;
    this.#changed.emit('session', parent.id);
    // Busy or waiting: its wait returns the request, or sessionChanged offers it when the turn ends.
    if (parent.state !== 'idle' || this.#parentWaiting(parent.id)) return;
    this.#permissionNotices.set(requestId, sessionId);
    void this.#sendReport(child, parent, permissionNotice(child, permission), false).catch((error: unknown) =>
      this.#d.log.warn('hub permission notice failed', { child: child.id, error: String(error) }),
    );
  }

  permissionResolved(requestId: string): void {
    this.#permissionNotices.delete(requestId);
  }

  #parentWaiting(parentId: string): boolean {
    return [...this.#waiting.keys()].some((key) => key.startsWith(`${parentId}>`));
  }

  /**
   * A report from a child to its parent. When the parent is in a `wait` on that child, the wait
   * returns it (recorded only, no second prompt); otherwise the parent is prompted with it.
   * The bookkeeping happens before the first await, so a wait woken by the same state change sees it.
   */
  async #sendReport(
    child: SessionSummary,
    parent: SessionSummary,
    text: string,
    done: boolean,
    prompt = true,
  ) {
    const key = `${parent.id}>${child.id}`;
    const parentIsWaiting = (this.#waiting.get(key) ?? 0) > 0;
    if (parentIsWaiting) this.#queueReport(child, text);
    if (done) {
      this.#finished.add(child.id);
      this.#sessionFinished(child.id);
    }
    this.#changed.emit('session', child.id);
    const delivery = this.#d.sessions.deliverHubMessage({
      fromSessionId: child.id,
      toSessionId: parent.id,
      direction: 'report',
      text,
      deliver: !parentIsWaiting && prompt,
    });
    if (done) this.#slotsChanged(parent.id);
    const result = await delivery;
    if (parentIsWaiting)
      return { delivered: true, started: false, state: parent.state, reason: 'Returned through wait' };
    // Queued: it is kept with the parent and sent when it goes on, so a `wait` must not return it as well.
    if (!result.delivered && !result.queued && !result.unconfirmed) {
      this.#queueReport(child, text);
      this.#changed.emit('session', child.id);
    }
    return result;
  }

  #queueReport(child: SessionSummary, text: string): void {
    const queue = this.#reports.get(child.id) ?? [];
    queue.push(hubEnvelope(child, text));
    this.#reports.set(child.id, queue);
  }

  /**
   * Follow a hub child's turns. When a turn ends (back to idle after working) the child has done
   * its task: if it never called `report_to_parent`, its last reply becomes the report, so the
   * parent hears back and the slot frees up. Then it is archived (settings `hub.autoArchive`).
   * A new turn (a follow-up message) makes it count as running again.
   */
  #trackTurn(s: SessionSummary, verifying = false) {
    const prev = this.#lastState.get(s.id);
    this.#lastState.set(s.id, s.state);
    const before = this.#turnState.get(s.id);
    if (s.state !== 'starting') this.#turnState.set(s.id, s.state);
    if (s.archived) {
      this.#worked.delete(s.id);
      return;
    }
    if (s.state === 'login-needed') {
      this.#finished.delete(s.id);
      this.#worked.delete(s.id);
      this.#reportedThisTurn.delete(s.id);
      const parent = s.parentId ? this.#d.sessions.get(s.parentId) : undefined;
      // A parent on the same CLI would only run into the same login: it hears when its child works again.
      if (prev !== 'login-needed')
        void this.notice(
          s,
          `${s.title} stopped: the user has to log in to ${PROVIDERS[s.provider].label} again. It continues by itself after that; do not start it again.`,
          false,
          parent?.backend !== s.backend,
        );
      return;
    }
    if (s.state === 'paused') {
      this.#finished.delete(s.id);
      this.#worked.delete(s.id);
      this.#reportedThisTurn.delete(s.id);
      if (prev !== 'paused')
        void this.notice(
          s,
          `${s.title} is paused on a provider usage limit${s.usagePause?.resetsAt ? ` until ${s.usagePause.resetsAt}` : ''}.`,
        );
      return;
    }
    if (s.state === 'running' || s.state === 'waiting') {
      if (before !== 'running' && before !== 'waiting') {
        // A new turn after the last one ended: it is at work again.
        this.#finished.delete(s.id);
        this.#reportedThisTurn.delete(s.id);
      }
      this.#worked.add(s.id);
      return;
    }
    // A relaunch under way (the hub is checking the first turn) passes through idle: not a turn that ended.
    if (s.state !== 'idle' || !this.#worked.has(s.id) || verifying) return;
    // A build or a timer is still going: it continues by itself, so it is not done yet.
    if (s.background) return;
    // Its own children still run: it will be prompted with their reports, so it is not done yet.
    if (this.#running(s.id) > 0 || this.#d.sessions.permissions(s.id).some((p) => p.limitRaise)) return;
    this.#worked.delete(s.id);
    void this.#turnEnded(s).catch((e) =>
      this.#d.log.warn('finishing a hub child failed', { id: s.id, error: String(e) }),
    );
  }

  /**
   * CLI sub-agents (origin 'subagent') have no process of their own and stay `done` in the tree
   * forever. When their parent's turn or start ends the finished ones are archived,
   * behind the same `hub.autoArchive` setting as hub children. A sub-agent that finishes after
   * its parent went idle is archived right away.
   */
  #trackSubagents(s: SessionSummary) {
    const prev = this.#subPrev.get(s.id);
    this.#subPrev.set(s.id, s.state);
    if (s.archived) return;
    let parentId: string | undefined;
    if (s.origin === 'subagent') {
      // The chat above it, also from a nested one: its end can be what a finished one above it waited for.
      let chat = s.parentId ? this.#d.sessions.get(s.parentId) : undefined;
      while (chat?.origin === 'subagent')
        chat = chat.parentId ? this.#d.sessions.get(chat.parentId) : undefined;
      if (chat?.state === 'idle' && DONE_STATES.includes(s.state)) parentId = chat.id;
    } else if (s.state === 'idle' && (prev === 'starting' || prev === 'running' || prev === 'waiting')) {
      parentId = s.id;
    }
    if (!parentId) return;
    const id = parentId;
    queueMicrotask(
      () =>
        void this.#archiveFinishedSubagents(id).catch((e) =>
          this.#d.log.warn('archiving sub-agents failed', { parent: id, error: String(e) }),
        ),
    );
  }

  /** Archiving takes everything below along, so nothing there may still work. */
  #finishedTree(s: SessionSummary): boolean {
    return (
      DONE_STATES.includes(s.state) &&
      this.#d.sessions.list({ parentId: s.id }).every((c) => c.archived || this.#finishedTree(c))
    );
  }

  async #archiveFinishedSubagents(parentId: string) {
    if (!(this.#d.autoArchive?.() ?? true)) return;
    if (this.#d.sessions.get(parentId)?.state !== 'idle') return;
    for (const c of this.#d.sessions.list({ parentId })) {
      if (c.origin !== 'subagent' || c.archived || !this.#finishedTree(c)) continue;
      await this.#d.sessions.archive(c.id, true);
      this.#d.log.info('archived finished sub-agent', { parent: parentId, child: c.id });
    }
  }

  async #turnEnded(s: SessionSummary) {
    const parent = s.parentId ? this.#d.sessions.get(s.parentId) : undefined;
    if (!parent) return;
    const reported = this.#reportedThisTurn.has(s.id);
    if (!reported) {
      const reply = lastReply(this.#d.sessions.items(s.id));
      const text = reply
        ? `${reply}\n\n(The session ended its turn without report_to_parent: this is its last reply.)`
        : '(The session ended its turn without a reply or report.)';
      await this.#sendReport(s, parent, text, true);
    }
    this.#reportedThisTurn.delete(s.id);
    // Only a child that said it is done (report_to_parent) is put away. One that just stopped talking
    // is most often asking the user something or stuck: it stays in the tree, where the user sees it.
    if (!reported || !(this.#d.autoArchive?.() ?? true)) return;
    const now = this.#d.sessions.get(s.id);
    // Something brought it back to work meanwhile: leave it.
    if (now?.state !== 'idle' || !this.#finished.has(s.id)) return;
    await this.#d.sessions.archive(s.id, true);
    this.#d.log.info('archived finished hub child', { parent: parent.id, child: s.id });
  }

  async waitPermissions(
    caller: SessionSummary,
    waitS: number,
    signal?: AbortSignal,
  ): Promise<WaitPermissionsResult> {
    const key = `${caller.id}>*`;
    this.#waiting.set(key, (this.#waiting.get(key) ?? 0) + 1);
    const deadline = Date.now() + waitS * 1000;
    try {
      for (;;) {
        if (signal?.aborted) return { permissions: [], timed_out: true };
        const permissions = childPermissions(this.#d, caller);
        if (permissions.length) return { permissions, timed_out: false };
        const left = deadline - Date.now();
        if (left <= 0) return { permissions: [], timed_out: true };
        await this.#nextChange(caller.id, left, signal);
      }
    } finally {
      const n = (this.#waiting.get(key) ?? 1) - 1;
      if (n > 0) this.#waiting.set(key, n);
      else this.#waiting.delete(key);
    }
  }

  async waitSession(
    caller: SessionSummary,
    target: SessionSummary,
    waitS: number,
    signal?: AbortSignal,
  ): Promise<WaitSessionResult> {
    const key = `${caller.id}>${target.id}`;
    const isChild = target.parentId === caller.id;
    this.#waiting.set(key, (this.#waiting.get(key) ?? 0) + 1);
    const previousResume = this.#resumed.get(target.id);
    const startedIdle = target.state === 'idle';
    const deadline = Date.now() + waitS * 1000;
    // A just-spawned child can still read as idle before its TASK turn starts: give it a moment.
    const idleGraceUntil = startedIdle ? Date.now() + 3000 : 0;
    let sawActive = !startedIdle;
    try {
      for (;;) {
        const now = this.#d.sessions.get(target.id);
        if (signal?.aborted) {
          return {
            session_id: target.id,
            state: now?.state ?? 'stopped',
            reports: [],
            finished: false,
            timed_out: true,
          };
        }
        const reports = isChild ? (this.#reports.get(target.id) ?? []) : [];
        const resumed = this.#resumed.get(target.id) !== previousResume;
        const finished = this.#finished.has(target.id) || !now || DONE_STATES.includes(now.state);
        if (now && now.state !== 'idle') sawActive = true;
        const idleNow =
          now?.state === 'idle' &&
          !now.background &&
          !this.#verifying(target.id) &&
          (sawActive || Date.now() >= idleGraceUntil);
        const permissions = isChild ? childPermissions(this.#d, caller) : [];
        if (
          reports.length > 0 ||
          finished ||
          idleNow ||
          permissions.length > 0 ||
          now?.state === 'paused' ||
          now?.state === 'login-needed' ||
          resumed
        ) {
          if (isChild) this.#reports.delete(target.id);
          return {
            ...(permissions.length ? { permissions } : {}),
            ...(now?.statusLine ? { status: now.statusLine } : {}),
            ...(now?.usagePause?.resetsAt ? { resets_at: now.usagePause.resetsAt } : {}),
            ...(now ? loginNeeded(now) : {}),
            ...(resumed ? { resumed: true } : {}),
            session_id: target.id,
            state: now?.state ?? 'stopped',
            reports,
            finished,
            timed_out: false,
          };
        }
        const left = deadline - Date.now();
        if (left <= 0) {
          return {
            session_id: target.id,
            state: now?.state ?? 'stopped',
            reports: [],
            finished: false,
            timed_out: true,
          };
        }
        await this.#nextChange(
          target.id,
          Math.min(left, startedIdle && !sawActive ? 500 : left),
          signal,
          caller.id,
        );
      }
    } finally {
      const n = (this.#waiting.get(key) ?? 1) - 1;
      if (n > 0) this.#waiting.set(key, n);
      else this.#waiting.delete(key);
    }
  }

  /** Resolve on the next target or caller change (bus event, report or registry state change), or after `ms`. */
  #nextChange(sessionId: string, ms: number, signal?: AbortSignal, callerId?: string): Promise<void> {
    return new Promise((resolve) => {
      const stop = new AbortController();
      const done = () => {
        clearTimeout(t);
        this.#changed.off('session', on);
        signal?.removeEventListener('abort', done);
        stop.abort();
        resolve();
      };
      const on = (id: string) => (id === sessionId || id === callerId) && done();
      const t = setTimeout(done, Math.max(0, ms));
      this.#changed.on('session', on);
      signal?.addEventListener('abort', done, { once: true });
      // Also wake on registry state changes the bus may not carry (e.g. the in-memory fake).
      const cur = this.#d.sessions.get(sessionId)?.state;
      this.#d.sessions
        .waitFor(
          sessionId,
          ALL_STATES.filter((st) => st !== cur),
          { timeoutMs: Math.max(1, ms), signal: stop.signal },
        )
        .then(done, () => undefined);
    });
  }

  sessionGone(sessionId: string) {
    this.#finished.delete(sessionId);
    this.#resumed.delete(sessionId);
    this.#subPrev.delete(sessionId);
    this.#reports.delete(sessionId);
    this.#lastState.delete(sessionId);
    this.#turnState.delete(sessionId);
    this.#worked.delete(sessionId);
    this.#reportedThisTurn.delete(sessionId);
    for (const [requestId, childId] of this.#permissionNotices) {
      if (childId === sessionId) this.#permissionNotices.delete(requestId);
    }
    this.#changed.emit('session', sessionId);
  }
}
