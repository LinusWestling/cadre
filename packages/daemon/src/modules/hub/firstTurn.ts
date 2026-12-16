import type {
  ChatItem,
  HubPromptResult,
  ProviderUsage,
  SessionState,
  SessionSummary,
} from '@aieditor/shared';
import type { HubDeps } from './service.ts';

/** How long a spawned child has to show its first activity once its CLI is up. */
export const FIRST_TURN_MS = 30_000;
/** How long a child's CLI may take to come up before the child counts as never started. */
export const LAUNCH_MS = 60_000;
/** How long a working child may be silent before its parent is told it looks stalled. */
export const STALL_MS = 10 * 60_000;

/** What the agent itself did: its first turn has started. */
const ACTIVITY: ReadonlySet<ChatItem['kind']> = new Set(['agent', 'thought', 'tool', 'plan']);
/** System items of a turn the user (or the parent) stopped. */
const STOPPED: ReadonlySet<string> = new Set(['stopped', 'stop-forced']);
const TERMINAL: ReadonlySet<SessionState> = new Set(['error', 'stopped', 'done', 'paused', 'login-needed']);

/** The child waits for the user's login and goes on by itself after it: neither started nor failed. */
export const LOGIN_NEEDED = 'login needed';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const span = (ms: number) =>
  ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.max(1, Math.round(ms / 1000))} s`;

export interface FirstTurnResult {
  started: boolean;
  /** Why it never started. */
  reason?: string;
  /** Closed, archived or stopped by the user while it was checked: nobody relaunches or marks it. */
  abandoned?: boolean;
}

/**
 * Why a child that showed nothing will not start, or undefined while it still might. Pure.
 * `fresh`: the items appended since the task was handed over.
 */
export function startFailure(
  child: SessionSummary,
  fresh: ChatItem[],
  delivery: HubPromptResult | undefined,
  usage: ProviderUsage[] = [],
): string | undefined {
  const systems = fresh.filter((it): it is Extract<ChatItem, { kind: 'system' }> => it.kind === 'system');
  const last = (code: string) => [...systems].reverse().find((it) => it.code === code);
  const exit = /\bexit(?:ed)?\D{0,3}(\d+)/i.exec(`${child.statusLine ?? ''} ${last('crashed')?.text ?? ''}`);
  if (exit) return `process exited (code ${exit[1]})`;
  if (child.state === 'paused' || last('limit') || child.statusLine === 'limit reached')
    return 'usage limit reached';
  if (child.state === 'login-needed') return LOGIN_NEEDED;
  if (last('auth-expired')) return 'signed out';
  if (last('not-installed')) return 'CLI not installed';
  if (last('unavailable')) return 'backend unavailable';
  const now = Date.now();
  if (
    usage.some(
      (u) =>
        u.provider === child.provider &&
        u.limitHit &&
        (!u.limitHit.resetsAt || Date.parse(u.limitHit.resetsAt) > now),
    )
  )
    return 'usage limit reached';
  if (!TERMINAL.has(child.state)) return undefined;
  const error = [...systems].reverse().find((it) => it.level === 'error');
  return delivery?.reason ?? error?.text.split('\n')[0] ?? child.statusLine ?? `the agent is ${child.state}`;
}

/**
 * Does a spawned agent actually start working? `confirm` watches a child until its first turn shows
 * in the transcript; the same sweep flags a child that started and then went silent for a long time.
 * Nothing here stops a CLI: a relaunch or a mark is the spawn's decision.
 */
export class FirstTurnWatch {
  readonly #d: HubDeps;
  readonly #notice: (child: SessionSummary, text: string) => void;
  readonly #turnMs: number;
  readonly #launchMs: number;
  readonly #stallMs: number;
  readonly #pollMs: number;
  /** Children whose first turn is being checked: the stall sweep leaves them alone. */
  readonly #checking = new Set<string>();
  /** Working children, what was last seen of them and since when nothing changed. */
  readonly #quiet = new Map<string, { mark: string; since: number; told: boolean }>();
  readonly #sweep: NodeJS.Timeout;
  #disposed = false;

  constructor(deps: HubDeps, notice: (child: SessionSummary, text: string) => void) {
    this.#d = deps;
    this.#notice = notice;
    this.#turnMs = deps.firstTurnMs ?? FIRST_TURN_MS;
    this.#launchMs = deps.launchMs ?? LAUNCH_MS;
    this.#stallMs = deps.stallMs ?? STALL_MS;
    this.#pollMs = Math.max(10, Math.min(200, Math.floor(this.#turnMs / 10)));
    this.#sweep = setInterval(
      () => this.#sweepQuiet(),
      Math.max(20, Math.min(30_000, Math.floor(this.#stallMs / 4))),
    );
    this.#sweep.unref();
  }

  /**
   * Hand the child its task and wait until its first turn is confirmed: the backend accepted the
   * prompt and something the agent did (text, thought, tool call, plan) is in its transcript. A CLI
   * that is still starting does not use up the window. `signal` cancels a delivery that is still
   * in flight once the answer is known.
   */
  async confirm(
    childId: string,
    deliver: (signal: AbortSignal) => Promise<HubPromptResult>,
  ): Promise<FirstTurnResult> {
    const first = this.#d.sessions.get(childId);
    if (!first || this.#disposed) return { started: false, abandoned: true };
    const seen = this.#d.sessions.items(childId).length;
    const begun = Date.now();
    const cancel = new AbortController();
    let delivery: HubPromptResult | undefined;
    deliver(cancel.signal).then(
      (r) => {
        delivery = r;
      },
      (error: unknown) => {
        delivery = {
          delivered: false,
          started: false,
          state: first.state,
          reason: error instanceof Error ? error.message : String(error),
        };
      },
    );
    this.#checking.add(childId);
    try {
      let launched = first.state === 'starting' ? undefined : begun;
      for (;;) {
        await sleep(this.#pollMs);
        const child = this.#d.sessions.get(childId);
        if (this.#disposed || !child || child.archived) return { started: false, abandoned: true };
        const fresh = this.#d.sessions.items(childId).slice(seen);
        if (fresh.some((it) => ACTIVITY.has(it.kind))) return { started: true };
        // Stopped by the user or the parent: it is theirs to start again, not ours to relaunch.
        if (
          child.statusLine === 'stopped' ||
          child.statusLine === 'stopping' ||
          fresh.some((it) => it.kind === 'system' && STOPPED.has(it.code ?? ''))
        )
          return { started: false, abandoned: true };
        if (launched === undefined && child.state !== 'starting') launched = Date.now();
        const failure = startFailure(child, fresh, delivery, this.#d.usage?.());
        if (failure) return { started: false, reason: failure };
        if (launched === undefined) {
          if (Date.now() - begun > this.#launchMs)
            return {
              started: false,
              reason: `the CLI did not finish starting within ${span(this.#launchMs)}`,
            };
        } else if (Date.now() - launched > this.#turnMs) {
          return { started: false, reason: `no response from the agent within ${span(this.#turnMs)}` };
        }
      }
    } finally {
      this.#checking.delete(childId);
      if (!delivery) cancel.abort(new Error('The task was not confirmed to start'));
    }
  }

  /** True while a child's first turn is being checked: `wait` must not call it idle yet. */
  isChecking(sessionId: string): boolean {
    return this.#checking.has(sessionId);
  }

  /**
   * The transcript of a working child changed (also in place: a streaming reply, a running tool).
   * Hub items are the hub's own words (a report recorded in the child's chat): not activity.
   */
  activity(sessionId: string, item: ChatItem): void {
    const known = this.#quiet.get(sessionId);
    if (!known || item.kind === 'hub') return;
    known.since = Date.now();
    known.told = false;
  }

  /** A working child that shows nothing for `stallMs` is flagged to its parent once. It is not killed. */
  #sweepQuiet(): void {
    const now = Date.now();
    const working = new Set<string>();
    for (const s of this.#d.sessions.list()) {
      if (
        s.origin !== 'hub' ||
        !s.parentId ||
        s.archived ||
        (s.state !== 'running' && s.state !== 'waiting') ||
        this.#checking.has(s.id)
      )
        continue;
      working.add(s.id);
      const own = this.#d.sessions.items(s.id).filter((it) => it.kind !== 'hub').length;
      const mark = `${own}|${s.updatedAt}`;
      const known = this.#quiet.get(s.id);
      if (!known || known.mark !== mark) {
        this.#quiet.set(s.id, { mark, since: now, told: false });
        continue;
      }
      if (known.told || now - known.since < this.#stallMs) continue;
      known.told = true;
      this.#notice(
        s,
        `${s.title} looks stalled: nothing in its chat for ${span(this.#stallMs)} while it is still ${s.state}. It is not stopped: send it a message, check its CLI, or stop it.`,
      );
    }
    for (const id of [...this.#quiet.keys()]) if (!working.has(id)) this.#quiet.delete(id);
  }

  dispose(): void {
    this.#disposed = true;
    clearInterval(this.#sweep);
  }
}
