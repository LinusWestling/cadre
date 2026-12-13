import type { ProviderId, ProviderUsage, SessionSummary } from '@aieditor/shared';
import type { HubReports } from './reports.ts';
import type { HubDeps } from './service.ts';

const STAGGER_MS = 1_000;
const CONTINUE =
  'The app restarted and interrupted your turn. Continue where you stopped (check your worktree), finish, then call report_to_parent once.';

/** Continue interrupted hub trees after startup, one session at a time and within the usual spawn limits. */
export class HubRestartResumes {
  readonly #usage = new Map<ProviderId, ProviderUsage>();
  readonly #attempted = new Set<string>();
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
  ) {
    this.#deps = deps;
    this.#reports = reports;
    this.#hasSlot = hasSlot;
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
        this.#limited(session)
      )
        this.#deps.sessions.pauseForLimit(session.id);
    }
  }

  #ready(): SessionSummary | undefined {
    const sessions = this.#deps.sessions.list();
    this.#syncLimits(sessions);
    return sessions
      .filter((s) => s.interruptedAt && !s.archived && !this.#attempted.has(s.id))
      .sort((a, b) => a.depth - b.depth || a.createdAt.localeCompare(b.createdAt))
      .find((session) => {
        if (
          session.usagePause ||
          session.state === 'paused' ||
          this.#limited(session) ||
          !this.#deps.sessions.backend(session.backend) ||
          (session.provider === 'kimi' && this.#deps.kimiAgentApproval?.() !== true)
        )
          return false;
        const children = this.#children(session.id);
        if (children.length > 0) {
          if (!session.parentId) return true;
          const parent = this.#deps.sessions.get(session.parentId);
          return !!parent && !parent.archived && this.#hasSlot(parent.id, session.provider);
        }
        if (session.origin !== 'hub' || !session.parentId) return false;
        const parent = this.#deps.sessions.get(session.parentId);
        return !!parent && !parent.archived && this.#hasSlot(parent.id, session.provider);
      });
  }

  schedule(): void {
    if (!this.#started || this.#disposed || this.#running || this.#timer || !this.#ready()) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      const session = this.#ready();
      if (!session) return;
      this.#running = true;
      void this.#resume(session)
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
    const result = children.length
      ? await this.#resumeParent(session, children)
      : session.parentId
        ? await this.#deps.sessions.deliverHubMessage({
            fromSessionId: session.parentId,
            toSessionId: session.id,
            direction: 'message',
            text: CONTINUE,
          })
        : undefined;
    if (!result || this.#disposed) return;
    const current = this.#deps.sessions.get(session.id);
    if (!current || current.archived) return;
    if (children.length === 0 && result.started)
      this.#reports.notice(current, `${current.title} resumed after the app restarted.`, true);
    else if (!result.started)
      this.#deps.log.warn('hub restart delivery failed', { session: session.id, reason: result.reason });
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
      text: `The app restarted and interrupted your turn. Your hub children are:\n${states}\nContinue where you stopped and coordinate their work.`,
    });
  }

  dispose(): void {
    this.#disposed = true;
    clearTimeout(this.#timer);
  }
}
