import type { ProviderId, ProviderUsage, SessionSummary } from '@aieditor/shared';
import type { RecoveryGate } from './recoveryGate.ts';
import type { HubReports } from './reports.ts';
import type { HubDeps } from './service.ts';

const STAGGER_MS = 1_000;
/** Waits before a recovery that could not start (full cap, backend not up) is tried again; then it is left. */
export const RESTART_RETRY_MS = [5_000, 30_000, 120_000, 300_000];
const LIVE_STATES: SessionSummary['state'][] = ['starting', 'running', 'waiting', 'idle'];
const CONTINUE =
  'The app restarted and interrupted your turn. Continue where you stopped (check your worktree), finish, then call report_to_parent once.';

/** Continue interrupted sessions after startup, one session at a time and within the usual spawn limits. */
export class HubRestartResumes {
  readonly #usage = new Map<ProviderId, ProviderUsage>();
  readonly #attempted = new Set<string>();
  /** Recoveries that could not start: how often, and when the next try is due. */
  readonly #retries = new Map<string, { count: number; at: number }>();
  readonly #retryTimers = new Set<NodeJS.Timeout>();
  readonly #gate: RecoveryGate;
  readonly #deps: HubDeps;
  readonly #reports: HubReports;
  readonly #hasSlot: (parentId: string, provider: ProviderId) => boolean;
  #timer?: NodeJS.Timeout;
  #running = false;
  #started = false;
  #disposed = false;

  constructor(
    deps: HubDeps,
    reports: HubReports,
    hasSlot: (parentId: string, provider: ProviderId) => boolean,
    gate: RecoveryGate,
  ) {
    this.#deps = deps;
    this.#reports = reports;
    this.#hasSlot = hasSlot;
    this.#gate = gate;
    gate.onRelease(() => this.schedule());
  }

  start(): void {
    this.#started = true;
    this.schedule();
  }

  usageChanged(usage: ProviderUsage): void {
    this.#usage.set(usage.provider, usage);
    this.schedule();
  }

  #limited(session: SessionSummary): boolean {
    const hit = this.#usage.get(session.provider)?.limitHit;
    return !!hit && (!hit.resetsAt || Date.parse(hit.resetsAt) > Date.now());
  }

  #children(sessionId: string): SessionSummary[] {
    return this.#deps.sessions.list({ parentId: sessionId }).filter((s) => s.origin === 'hub' && !s.archived);
  }

  #syncLimits(sessions: SessionSummary[]): void {
    for (const session of sessions) {
      if (
        session.interruptedAt &&
        session.origin === 'hub' &&
        session.parentId &&
        !session.archived &&
        !session.usagePause &&
        session.state !== 'paused' &&
        session.state !== 'login-needed' &&
        this.#limited(session)
      )
        this.#deps.sessions.pauseForLimit(session.id);
    }
  }

  #ready(): SessionSummary | undefined {
    const sessions = this.#deps.sessions.list();
    this.#syncLimits(sessions);
    return sessions
      .filter(
        (s) =>
          s.interruptedAt &&
          !s.archived &&
          // Being started (the user prompted it) or already up: it needs no recovery prompt on top.
          !LIVE_STATES.includes(s.state) &&
          !this.#attempted.has(s.id) &&
          (this.#retries.get(s.id)?.at ?? 0) <= Date.now(),
      )
      .sort((a, b) => a.depth - b.depth || a.createdAt.localeCompare(b.createdAt))
      .find((session) => {
        if (
          session.usagePause ||
          session.state === 'paused' ||
          session.state === 'login-needed' ||
          this.#limited(session) ||
          !this.#deps.sessions.backend(session.backend) ||
          (session.provider === 'kimi' && this.#deps.kimiAgentApproval?.() !== true)
        )
          return false;
        if (!session.parentId) return session.origin === 'user';
        if (session.origin !== 'hub') return false;
        const parent = this.#deps.sessions.get(session.parentId);
        return !!parent && !parent.archived && this.#hasSlot(parent.id, session.provider);
      });
  }

  schedule(): void {
    if (!this.#started || this.#disposed || this.#running || this.#timer || this.#gate.busy || !this.#ready())
      return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      // The other coordinator is dispatching: its release schedules this one again.
      if (this.#gate.busy) return;
      const session = this.#ready();
      if (!session) return;
      this.#running = true;
      void this.#gate
        .run(() => this.#resume(session))
        .catch((error: unknown) =>
          this.#deps.log.warn('hub restart resume failed', { session: session.id, error: String(error) }),
        )
        .finally(() => {
          this.#running = false;
          this.schedule();
        });
    }, STAGGER_MS).unref();
  }

  async #resume(session: SessionSummary): Promise<void> {
    this.#attempted.add(session.id);
    const children = this.#children(session.id);
    if (!session.parentId && !children.length) {
      // Retry restores any prompt still waiting for the CLI before considering a continuation.
      try {
        const after = await this.#deps.sessions.retry(session.id, 'restart');
        if (!after.interruptedAt) {
          this.#retries.delete(session.id);
          return;
        }
      } catch (error) {
        this.#deps.log.warn('standalone restart failed', { session: session.id, error: String(error) });
      }
      if (!this.#disposed) this.#retryLater(session.id);
      return;
    }
    const result =
      !children.length && session.parentId
        ? await this.#deps.sessions.deliverHubMessage({
            fromSessionId: session.parentId,
            toSessionId: session.id,
            direction: 'message',
            text: CONTINUE,
            keepForRetry: false,
          })
        : await this.#resumeParent(session, children);
    if (this.#disposed) return;
    const current = this.#deps.sessions.get(session.id);
    if (!current || current.archived) return;
    if (result.started) this.#retries.delete(session.id);
    if (children.length === 0 && result.started)
      void this.#reports.notice(
        current,
        `${current.title} resumed after the app restarted.`,
        true,
        this.#mayPrompt(current.parentId),
      );
    else if (!result.delivered && !result.queued && !result.unconfirmed) {
      this.#deps.log.warn('hub restart delivery failed', { session: session.id, reason: result.reason });
      this.#retryLater(session.id);
    }
  }

  /**
   * A recovery that could not start (its provider cap was full, the backend rejected the launch) is tried
   * again after a growing wait, a few times. It stays eligible only while its `interruptedAt` is kept.
   */
  #retryLater(sessionId: string): void {
    const waits = this.#deps.restartRetryMs ?? RESTART_RETRY_MS;
    const count = this.#retries.get(sessionId)?.count ?? 0;
    const wait = waits[count];
    if (wait === undefined) return;
    this.#retries.set(sessionId, { count: count + 1, at: Date.now() + wait });
    this.#attempted.delete(sessionId);
    const timer = setTimeout(() => {
      this.#retryTimers.delete(timer);
      this.schedule();
    }, wait + 1).unref();
    this.#retryTimers.add(timer);
  }

  /**
   * May a recovery notice prompt this parent? A parent that is up may. One that is stopped only if it is
   * itself waiting to be recovered here: a notice must not restart a parent the user stopped, a usage-paused
   * one, or a Kimi parent while `hub.kimiAgentApproval` is off (D56). Otherwise the notice is recorded only.
   */
  #mayPrompt(parentId: string | undefined): boolean {
    const parent = parentId ? this.#deps.sessions.get(parentId) : undefined;
    if (!parent || parent.archived) return false;
    if (LIVE_STATES.includes(parent.state)) return true;
    // Its own recovery failed and waits for a retry, or ran out of tries: the notice must not start it early.
    const retry = this.#retries.get(parent.id);
    const waits = this.#deps.restartRetryMs ?? RESTART_RETRY_MS;
    if (retry && (retry.at > Date.now() || retry.count >= waits.length)) return false;
    return (
      !!parent.interruptedAt &&
      !parent.usagePause &&
      parent.state !== 'paused' &&
      (parent.provider !== 'kimi' || this.#deps.kimiAgentApproval?.() === true)
    );
  }

  #resumeParent(parent: SessionSummary, children: SessionSummary[]) {
    const states = children
      .map(
        (child) =>
          `- ${child.title} (${child.id}): ${child.state}${child.statusLine ? ` · ${child.statusLine}` : ''}`,
      )
      .join('\n');
    return this.#deps.sessions.deliverHubMessage({
      fromSessionId: children[0]?.id ?? parent.id,
      toSessionId: parent.id,
      direction: 'report',
      keepForRetry: false,
      text: `The app restarted and interrupted your turn. Your hub children are:\n${states}\nContinue where you stopped and coordinate their work.`,
    });
  }

  dispose(): void {
    this.#disposed = true;
    clearTimeout(this.#timer);
    for (const timer of this.#retryTimers) clearTimeout(timer);
    this.#retryTimers.clear();
  }
}
