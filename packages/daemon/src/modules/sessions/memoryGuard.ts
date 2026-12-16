import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import type { SessionSummary } from '@aieditor/shared';
import { type Holding, mbOf, type Proc } from './processLedger.ts';

/** How often agent processes are measured. A test run can take gigabytes within a minute. */
export const MEMORY_CHECK_MS = 20_000;
/** A working agent is restarted only when it is over the limit on this many checks in a row. */
export const RESTART_AFTER_CHECKS = 2;
/** A working agent is told about stopped leftovers at most this often: each note is a message to it. */
export const REAP_NOTE_MS = 5 * 60_000;
/** Restarts for memory one session gets per hour; after that it is stopped and waits for the user. */
export const RESTARTS_PER_HOUR = 2;

export interface MemoryLimits {
  /** Minutes an idle agent keeps its CLI (0: never closed for idling). */
  idleSleepMin: number;
  /** One agent's memory in MB: over it an idle agent restarts, over twice it a working one is told (0: off). */
  memoryLimitMb: number;
  /** One working agent's memory in MB before everything it started is stopped and it restarts (0: off). */
  memoryStopMb: number;
}

/** How short the computer is on memory. */
export type Pressure = 'normal' | 'warn' | 'critical';

export type MemoryAction =
  | 'none'
  | 'sleep-idle'
  | 'sleep-large'
  | 'sleep-pressure'
  | 'warn'
  | 'reap'
  | 'restart';

/**
 * How long an agent must have been idle before memory pressure closes it: at once when critical, after
 * five minutes at the warning level (a chat the user is in the middle of keeps its CLI and its prompt cache).
 */
export const pressureIdleMs = (pressure: Pressure): number => (pressure === 'critical' ? 0 : 5 * 60_000);

const working = (s: Pick<SessionSummary, 'state'>) => s.state === 'running' || s.state === 'waiting';

/**
 * What to do with one agent. `mb`: its CLI and everything it started; `orphanMb`: the part that no longer
 * hangs under the CLI (the shell that started it is gone), which no tool call is waiting for. Pure.
 *
 * Idle: put to sleep after `idleSleepMin`, at once when over `memoryLimitMb`, and sooner when the computer
 * is short on memory (`pressureIdleMs`). Working: leftovers go first (`reap`); over twice the limit the agent and the user are
 * told (`warn`); over `memoryStopMb` with nothing left to reap it is restarted (`restart`).
 */
export function memoryAction(
  session: Pick<SessionSummary, 'state' | 'updatedAt'>,
  use: { mb: number; orphanMb: number },
  limits: MemoryLimits,
  now: number,
  pressure: Pressure = 'normal',
): MemoryAction {
  const { idleSleepMin, memoryLimitMb, memoryStopMb } = limits;
  const { mb, orphanMb } = use;
  if (session.state === 'idle') {
    if (memoryLimitMb > 0 && mb > memoryLimitMb) return 'sleep-large';
    const idleMs = now - Date.parse(session.updatedAt);
    if (idleSleepMin > 0 && idleMs >= idleSleepMin * 60_000) return 'sleep-idle';
    if (
      pressure !== 'normal' &&
      idleMs >= pressureIdleMs(pressure) &&
      (idleSleepMin > 0 || memoryLimitMb > 0)
    )
      return 'sleep-pressure';
    return 'none';
  }
  if (!working(session)) return 'none';
  const overStop = memoryStopMb > 0 && mb > memoryStopMb;
  const overSoft = memoryLimitMb > 0 && mb > memoryLimitMb * 2;
  if (orphanMb > 0 && (overStop || overSoft || pressure !== 'normal')) return 'reap';
  if (overStop) return 'restart';
  return overSoft ? 'warn' : 'none';
}

export const size = (mb: number): string => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`);

/**
 * The program in a command line: "node", "git" (`ps` writes "(git)" for one that is exiting), "Google Chrome".
 * `ps` does not quote paths, so the two usual places with a space on a Mac are told apart here. Only the
 * program's own path counts: folders without a space, then "Name.app/Contents/".
 */
function programOf(command: string): string {
  const path = command.replaceAll('/Application Support/', '/');
  const app = /^(?:\/[^/\s]+)*?\/([^/]+)\.app\/Contents\//.exec(path)?.[1];
  const name = app ?? (path.split(/\s+/)[0] ?? '').split('/').pop() ?? '';
  return name.replace(/^\((.+)\)$/, '$1') || 'process';
}

/** "12 × node (4.1 GB), 2 × esbuild (300 MB)": what is using the memory, largest first. Pure. */
export function largest(procs: readonly Proc[], count = 3): string {
  const groups = new Map<string, { n: number; kb: number }>();
  for (const p of procs) {
    const name = programOf(p.command);
    const g = groups.get(name) ?? { n: 0, kb: 0 };
    groups.set(name, { n: g.n + 1, kb: g.kb + p.rssKb });
  }
  return [...groups.entries()]
    .sort((a, b) => b[1].kb - a[1].kb)
    .slice(0, count)
    .map(([name, g]) => `${g.n} × ${name} (${size(Math.round(g.kb / 1024))})`)
    .join(', ');
}

const RULES =
  'Start only the processes the task needs: one test run at a time, never in watch mode, and stop every server or background command you started once you have what you need.';

/** What the agent reads when it is over twice the limit: its chance to clean up before the app does. */
export const warnPrompt = (mb: number, h: Holding, stopMb: number): string =>
  `Note from the app, not from the user: the processes you started are using ${size(mb)} of memory (${h.tree.length + h.orphans.length} processes: ${largest([...h.tree, ...h.orphans])}). Stop the ones you no longer need now. ${RULES}${stopMb > 0 ? ` Above ${size(stopMb)} the app stops all of them and restarts you.` : ''} Then continue your task.`;

/** What a working agent reads when its leftovers were stopped: it may have been using them (a server, a browser). */
export const reapedPrompt = (stopped: readonly Proc[], mb: number): string =>
  `Note from the app, not from the user: to free ${size(mb)} of memory the app stopped ${stopped.length} background ${stopped.length === 1 ? 'process' : 'processes'} you had started and whose shell had exited (${largest(stopped)}). If you were using one of them, such as a test server or a browser, that is why it is gone: start it again only if you still need it, as a background task of your own tool, not with nohup or &. ${RULES} While memory is short the app may do this again without another note. If you need none of them, carry on.`;

/** What the agent reads after a restart for memory. `why`: "your processes were using …". */
export const restartPrompt = (why: string): string =>
  `Note from the app, not from the user: ${why}, so the app stopped everything you had started and restarted you with the same conversation. Check where your work stands (files, git status), then continue the task where you stopped. ${RULES}`;

export interface MemoryGuardDeps {
  processes(): { session: SessionSummary; pid: number }[];
  /** `minIdleMs`: how long the session must have been idle, checked again at the moment of closing. */
  sleep(sessionId: string, note: string, minIdleMs?: number): Promise<boolean>;
  warn(sessionId: string, text: string): void;
  /** A message the agent reads (queued behind its running turn). */
  tell(sessionId: string, text: string): Promise<void>;
  /** The same, only if the agent is still working at that moment: `session` is as old as the check. */
  tellWorking(sessionId: string, text: string): Promise<boolean>;
  /**
   * Close a working agent's CLI. `resume`: a `tell` follows that starts it again with its conversation;
   * otherwise the session is left stopped for the user. False when the CLI cannot be closed or resumed.
   * `'superseded'`: closed, but the user stopped or changed the session meanwhile, so no `tell` follows.
   */
  halt(sessionId: string, note: string, resume: boolean): Promise<boolean | 'superseded'>;
  /** Stop showing a session as working when its restart could not be started. */
  cancel(sessionId: string): Promise<void>;
  limits(): MemoryLimits;
  /** What each agent holds; closes whatever belonged to a CLI that is no longer listed (agentProcesses.ts). */
  scan(roots: { sessionId: string; pid: number }[]): Promise<Map<string, Holding>>;
  /** Resolves when the processes a scan asked to exit are gone or killed. */
  settled(): Promise<void>;
  stopOrphans(sessionId: string): Promise<Proc[]>;
  pressure?: () => Promise<Pressure>;
  now?: () => number;
}

/** macOS: the kernel's own level (1 normal, 2 warning, 4 critical). Linux: the share of memory still available. */
export async function systemPressure(): Promise<Pressure> {
  if (process.platform === 'darwin') {
    const out = await new Promise<string>((resolve) =>
      execFile('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 3000 }, (_e, o) =>
        resolve(o ?? ''),
      ),
    );
    const level = Number(out.trim());
    return level >= 4 ? 'critical' : level >= 2 ? 'warn' : 'normal';
  }
  if (process.platform === 'linux') {
    const info = await readFile('/proc/meminfo', 'utf8').catch(() => '');
    const kb = (key: string) => Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(info)?.[1] ?? NaN);
    const share = kb('MemAvailable') / kb('MemTotal');
    return share < 0.05 ? 'critical' : share < 0.1 ? 'warn' : 'normal';
  }
  return 'normal';
}

/**
 * Keeps agents from eating the computer's memory (D64, D77). It measures every agent's CLI together with
 * everything that CLI started, including processes whose parent is gone, and:
 * - closes idle agents (the chat stays; the next message resumes the CLI with its history);
 * - stops leftovers of a working agent that is over its limit, and tells the agent what is gone;
 * - restarts a working agent that stays over the stop limit, with a note so it continues its task;
 * - when the computer itself runs short: closes idle agents at once, and at the critical level restarts
 *   the largest working one.
 * Whatever belonged to a closed CLI is stopped by the scan itself.
 */
export class MemoryGuard {
  readonly #deps: MemoryGuardDeps;
  readonly #warned = new Set<string>();
  /** Checks in a row a session has been over the stop limit. */
  readonly #over = new Map<string, number>();
  readonly #restarts = new Map<string, number[]>();
  /** When a session was last told that its leftovers were stopped. */
  readonly #told = new Map<string, number>();
  #timer: NodeJS.Timeout | undefined;
  #busy = false;

  constructor(deps: MemoryGuardDeps) {
    this.#deps = deps;
  }

  start(everyMs = MEMORY_CHECK_MS): void {
    if (process.platform === 'win32') return; // no `ps`
    // A check that fails (a session closed under it) is followed by the next one anyway.
    this.#timer = setInterval(() => void this.check().catch(() => {}), everyMs);
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
  }

  async check(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    try {
      await this.#check();
    } finally {
      this.#busy = false;
    }
  }

  async #check(): Promise<void> {
    const limits = this.#deps.limits();
    const procs = this.#deps.processes();
    const roots = () => this.#deps.processes().map((p) => ({ sessionId: p.session.id, pid: p.pid }));
    // Always: this is also what stops the leftovers of closed CLIs.
    const holdings = await this.#deps.scan(roots());
    const live = new Set(procs.map((p) => p.session.id));
    for (const id of this.#over.keys()) if (!live.has(id)) this.#over.delete(id);
    for (const id of this.#warned) if (!live.has(id)) this.#warned.delete(id);
    for (const id of this.#told.keys()) if (!live.has(id)) this.#told.delete(id);
    if (limits.idleSleepMin <= 0 && limits.memoryLimitMb <= 0 && limits.memoryStopMb <= 0) return;
    if (procs.length === 0) return;

    const now = (this.#deps.now ?? Date.now)();
    const pressure = await (this.#deps.pressure ?? systemPressure)().catch(() => 'normal' as const);
    let closed = false;
    const sized = procs.map(({ session }) => {
      const h = holdings.get(session.id) ?? { tree: [], orphans: [] };
      return { session, h, mb: mbOf(h.tree) + mbOf(h.orphans), orphanMb: mbOf(h.orphans) };
    });
    // Critical: the largest working agent goes even under its own limit (but not a small one).
    const largestWorking =
      pressure === 'critical'
        ? sized
            .filter((s) => working(s.session) && s.mb > Math.max(limits.memoryLimitMb, 1024))
            .sort((a, b) => b.mb - a.mb)[0]
        : undefined;

    for (const s of sized) {
      const { session, h, mb, orphanMb } = s;
      let action = memoryAction(session, { mb, orphanMb }, limits, now, pressure);
      if (s === largestWorking && (action === 'none' || action === 'warn')) action = 'restart';
      if (action !== 'restart') this.#over.delete(session.id);
      const freed = `Your next message starts it again with the same conversation.`;
      const reap = async () => {
        const stopped = await this.#deps.stopOrphans(session.id);
        if (!stopped.length) return;
        const one = stopped.length === 1;
        this.#deps.warn(
          session.id,
          `To free ${size(mbOf(stopped))} of memory, ${stopped.length} background ${one ? 'process' : 'processes'} this agent had started and left running ${one ? 'was' : 'were'} stopped (${largest(stopped)}).`,
        );
        // Without this it goes on with a server or browser that is gone. An idle agent is not woken for it.
        if (now - (this.#told.get(session.id) ?? 0) < REAP_NOTE_MS) return;
        const told = await this.#deps
          .tellWorking(session.id, reapedPrompt(stopped, mbOf(stopped)))
          .catch(() => false);
        if (told) this.#told.set(session.id, now);
      };
      if (action === 'sleep-large' || action === 'sleep-pressure') {
        const slept = await this.#deps.sleep(
          session.id,
          action === 'sleep-large'
            ? `This agent's processes had grown to ${size(mb)}, so they were closed to free memory. ${freed}`
            : `The computer is short on memory: this idle agent's processes were closed to free ${size(mb)}. ${freed}`,
          action === 'sleep-pressure' ? pressureIdleMs(pressure) : 0,
        );
        closed = slept || closed;
        if (slept) this.#warned.delete(session.id);
        // A CLI that cannot be closed now (it cannot resume, or holds a draft) still loses its leftovers.
        else if (orphanMb > 0) await reap();
      } else if (action === 'sleep-idle')
        closed =
          (await this.#deps.sleep(
            session.id,
            `Idle for ${limits.idleSleepMin} minutes: the agent's processes were closed to free ${size(mb)} of memory. ${freed}`,
            limits.idleSleepMin * 60_000,
          )) || closed;
      else if (action === 'reap') await reap();
      else if (action === 'warn') {
        if (this.#warned.has(session.id)) continue;
        this.#warned.add(session.id);
        this.#deps.warn(
          session.id,
          `This agent's processes are using ${size(mb)} of memory (${largest([...h.tree, ...h.orphans])}). It was asked to stop the ones it no longer needs.${limits.memoryStopMb > 0 ? ` Above ${size(limits.memoryStopMb)} they are all stopped and the agent restarts.` : ''}`,
        );
        await this.#deps.tell(session.id, warnPrompt(mb, h, limits.memoryStopMb)).catch(() => {});
      } else if (action === 'restart') {
        const seen = (this.#over.get(session.id) ?? 0) + 1;
        this.#over.set(session.id, seen);
        if (seen < RESTART_AFTER_CHECKS) continue;
        this.#over.delete(session.id);
        closed = (await this.#restart(session.id, mb, limits, now, roots)) || closed;
      }
    }
    // What the closed CLIs had started goes now, not at the next check.
    if (closed) await this.#deps.scan(roots());
  }

  async #restart(
    id: string,
    mb: number,
    limits: MemoryLimits,
    now: number,
    roots: () => { sessionId: string; pid: number }[],
  ): Promise<boolean> {
    const recent = (this.#restarts.get(id) ?? []).filter((at) => now - at < 3_600_000);
    const overStop = limits.memoryStopMb > 0 && mb > limits.memoryStopMb;
    const cause = (whose: string) =>
      overStop
        ? `${whose} processes were using ${size(mb)} of memory (the limit is ${size(limits.memoryStopMb)})`
        : `the computer ran out of memory and ${whose.toLowerCase()} processes were using the most (${size(mb)})`;
    const why = cause("This agent's").replace(/^t/, 'T');
    if (recent.length >= RESTARTS_PER_HOUR) {
      this.#restarts.set(id, recent);
      const stopped = await this.#deps.halt(
        id,
        `${why} for the third time within an hour. Everything it had started was stopped, and it was not restarted again. Send a message to continue.`,
        false,
      );
      return stopped !== false;
    }
    const halted = await this.#deps.halt(
      id,
      `${why}. Everything it had started was stopped, and the agent was restarted with the same conversation to continue its task.`,
      true,
    );
    if (!halted) {
      // This CLI cannot be started again with its conversation (or is busy starting): the user decides.
      if (!this.#warned.has(id)) {
        this.#warned.add(id);
        this.#deps.warn(id, `${why}. It cannot be restarted with its conversation, so it was left running.`);
      }
      return false;
    }
    this.#warned.delete(id);
    // Before a new CLI starts: the old one's processes must not run beside it, also not for the moment
    // a process takes to exit.
    await this.#deps.scan(roots());
    await this.#deps.settled();
    // The user stopped it (or sent it a message) while it was closing: their choice stands.
    if (halted === 'superseded') return true;
    this.#restarts.set(id, [...recent, now]);
    await this.#deps
      .tell(id, restartPrompt(cause('your')))
      .catch(() => this.#deps.cancel(id).catch(() => {}));
    return true;
  }
}
