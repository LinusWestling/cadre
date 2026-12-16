import type { ChatItem, ProviderId, ProviderUsage, SessionSummary } from '@aieditor/shared';
import type { RecoveryGate } from './recoveryGate.ts';
import type { HubReports } from './reports.ts';
import type { HubDeps } from './service.ts';

const STAGGER_MS = 1_000;
const CONTINUE =
  "Your provider's usage limit has reset. Continue where you stopped (check your worktree state), finish your task, then call report_to_parent once.";

/** How long after the reset time a child waits for a usage reading before it is resumed without one. */
export const RESET_GRACE_MS = 3 * 60_000;

/** When a paused child may be resumed on the clock alone, or NaN: its reset time lay ahead when it paused. */
function clockDeadline(session: SessionSummary): number {
  const pause = session.usagePause;
  const reset = Date.parse(pause?.resetsAt ?? '');
  return pause && reset > Date.parse(pause.at) ? reset + RESET_GRACE_MS : NaN;
}

/**
 * Has the limit that paused this child cleared? A new reading of its window with room says so. Without one,
 * the clock does once the reset time is well past: Claude's usage is only reported by a running Claude CLI,
 * so with every Claude session paused no reading ever comes. A reading that still shows a full window or a
 * limit always wins. Pure.
 */
export function limitCleared(
  session: SessionSummary,
  usage: ProviderUsage | undefined,
  now: number,
): boolean {
  const pause = session.usagePause;
  if (!pause || usage?.limitHit) return false;
  if (usage?.windows.some((w) => w.usedPct !== null && w.usedPct >= 100)) return false;
  if (now >= clockDeadline(session)) return true;
  if (!usage?.available) return false;
  const readAt = Date.parse(usage.windowsUpdatedAt ?? usage.updatedAt);
  const reset = pause.resetsAt ? Date.parse(pause.resetsAt) : NaN;
  // Expiry makes a stale window unknown. Only a new reading of that window verifies room.
  return (
    readAt > Date.parse(pause.at) &&
    (!Number.isFinite(reset) || now < reset || readAt >= reset) &&
    usage.windows.some((w) => w.id === pause.windowId && w.usedPct !== null && w.usedPct < 100)
  );
}

const RESET_TASK =
  "Your provider's usage limit has reset. The limit arrived before you could start, so here is your task again:";
const ACTIVITY: ReadonlySet<ChatItem['kind']> = new Set(['agent', 'thought', 'tool', 'plan']);

/**
 * The child's start task, when its CLI shows no work on it: the limit arrived while the child started, so
 * the task may never have reached the CLI. Undefined once the agent did anything after the task. Pure.
 */
export function undeliveredTask(childId: string, items: readonly ChatItem[]): string | undefined {
  let task: string | undefined;
  for (const item of items) {
    if (item.kind === 'hub' && item.direction === 'task' && item.toSessionId === childId) task = item.text;
    else if (task !== undefined && ACTIVITY.has(item.kind)) task = undefined;
  }
  return task;
}

/** Resume one task at a time, checking the account and session again just before dispatch. */
export class HubLimitResumes {
  readonly #usage = new Map<ProviderId, ProviderUsage>();
  readonly #attempted = new WeakSet<NonNullable<SessionSummary['usagePause']>>();
  #timer?: NodeJS.Timeout;
  /** Wakes `schedule` when the next paused child may be resumed on the clock alone. */
  #wake?: NodeJS.Timeout;
  #running = false;
  #disposed = false;

  readonly #deps: HubDeps;
  readonly #reports: HubReports;
  readonly #hasSlot: (parentId: string, provider: ProviderId) => boolean;
  readonly #gate: RecoveryGate;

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

  usageChanged(usage: ProviderUsage): void {
    this.#usage.set(usage.provider, usage);
    this.schedule();
  }

  /** Paused children that still wait for their one resume. */
  #waiting(): SessionSummary[] {
    return this.#deps.sessions
      .list()
      .filter(
        (s) =>
          s.origin === 'hub' &&
          (s.state === 'paused' || s.state === 'stopped') &&
          !s.archived &&
          s.usagePause &&
          !this.#attempted.has(s.usagePause) &&
          s.parentId &&
          this.#deps.sessions.get(s.parentId) &&
          !this.#deps.sessions.get(s.parentId)?.archived,
      );
  }

  #ready(): SessionSummary | undefined {
    const now = Date.now();
    return this.#waiting().find(
      (s) =>
        limitCleared(s, this.#usage.get(s.provider), now) && this.#hasSlot(s.parentId as string, s.provider),
    );
  }

  /** No reading may ever come (see `limitCleared`): look again when the first child's clock deadline passes. */
  #armWake(): void {
    clearTimeout(this.#wake);
    this.#wake = undefined;
    const now = Date.now();
    const next = Math.min(
      ...this.#waiting()
        .map(clockDeadline)
        .filter((at) => at > now),
    );
    if (!Number.isFinite(next)) return;
    this.#wake = setTimeout(
      () => {
        this.#wake = undefined;
        this.schedule();
      },
      Math.min(next - now + 50, 2 ** 31 - 1),
    ).unref();
  }

  schedule(): void {
    if (this.#disposed) return;
    this.#armWake();
    if (this.#running || this.#timer || this.#gate.busy || !this.#ready()) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      // The other coordinator is dispatching: its release schedules this one again.
      if (this.#gate.busy) return;
      const child = this.#ready();
      if (!child) return;
      this.#running = true;
      void this.#gate
        .run(() => this.#resume(child))
        .catch((error: unknown) =>
          this.#deps.log.warn('hub limit resume failed', { child: child.id, error: String(error) }),
        )
        .finally(() => {
          this.#running = false;
          this.schedule();
        });
    }, STAGGER_MS).unref();
  }

  async #resume(child: SessionSummary): Promise<void> {
    if (!child.usagePause || !child.parentId) return;
    this.#attempted.add(child.usagePause);
    // A start task the CLI never worked on goes with the resume message: "continue" alone would reach a CLI
    // that has no task in its history. It takes the ordinary resume path (capacity, a disabled backend, the
    // user's Stop and the delivery deadline all apply) and adds no second TASK card.
    const task = undeliveredTask(child.id, this.#deps.sessions.items(child.id));
    const result = await this.#deps.sessions.deliverHubMessage({
      fromSessionId: child.parentId,
      toSessionId: child.id,
      direction: 'message',
      text: task === undefined ? CONTINUE : `${RESET_TASK}\n\n${task}`,
      resumeAfterLimit: true,
    });
    if (this.#disposed) return;
    const current = this.#deps.sessions.get(child.id);
    if (!current || current.archived || (current.state === 'stopped' && !result.started)) return;
    void this.#reports.notice(
      current,
      result.started
        ? `${child.title} resumed after its provider usage limit cleared.`
        : `${child.title} could not resume after its provider usage limit cleared. ${result.reason ?? 'The agent did not start a turn.'}`,
      result.started,
    );
  }

  dispose(): void {
    this.#disposed = true;
    clearTimeout(this.#timer);
    clearTimeout(this.#wake);
  }
}
