import { execFile } from 'node:child_process';
import type { SessionSummary } from '@aieditor/shared';

/** How often agent processes are measured. */
export const MEMORY_CHECK_MS = 60_000;

/**
 * Memory in MB of `root` and everything it started, from `ps -axo pid=,ppid=,rss=` output (rss in KB).
 * 0 when the process is gone. Pure.
 */
export function treeMb(psOut: string, root: number): number {
  const rss = new Map<number, number>();
  const kids = new Map<number, number[]>();
  for (const line of psOut.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    if (!m) continue;
    const [pid, ppid, kb] = [Number(m[1]), Number(m[2]), Number(m[3])];
    rss.set(pid, kb);
    kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
  }
  if (!rss.has(root)) return 0;
  let kb = 0;
  const seen = new Set<number>();
  const todo = [root];
  while (todo.length) {
    const pid = todo.pop() as number;
    if (seen.has(pid)) continue;
    seen.add(pid);
    kb += rss.get(pid) ?? 0;
    todo.push(...(kids.get(pid) ?? []));
  }
  return Math.round(kb / 1024);
}

export type MemoryAction = 'sleep-idle' | 'sleep-large' | 'warn' | 'none';

/**
 * What to do with one agent process. An idle one is put to sleep after `idleSleepMin`, or at once when it is
 * over `memoryLimitMb`. A working one is never stopped: over twice the limit the user is told. Pure.
 */
export function memoryAction(
  session: Pick<SessionSummary, 'state' | 'updatedAt'>,
  mb: number,
  limits: { idleSleepMin: number; memoryLimitMb: number },
  now: number,
): MemoryAction {
  const { idleSleepMin, memoryLimitMb } = limits;
  if (session.state === 'idle') {
    if (memoryLimitMb > 0 && mb > memoryLimitMb) return 'sleep-large';
    const idleMs = now - Date.parse(session.updatedAt);
    if (idleSleepMin > 0 && idleMs >= idleSleepMin * 60_000) return 'sleep-idle';
    return 'none';
  }
  const working = session.state === 'running' || session.state === 'waiting';
  return working && memoryLimitMb > 0 && mb > memoryLimitMb * 2 ? 'warn' : 'none';
}

const size = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`);

export interface MemoryGuardDeps {
  processes(): { session: SessionSummary; pid: number }[];
  /** `minIdleMs`: how long the session must have been idle, checked again at the moment of closing. */
  sleep(sessionId: string, note: string, minIdleMs?: number): Promise<boolean>;
  warn(sessionId: string, text: string): void;
  limits(): { idleSleepMin: number; memoryLimitMb: number };
  /** `ps -axo pid=,ppid=,rss=` output. Tests script it. */
  ps?: () => Promise<string>;
  now?: () => number;
}

const ps = (): Promise<string> =>
  new Promise((resolve) =>
    execFile('ps', ['-axo', 'pid=,ppid=,rss='], { timeout: 8000, maxBuffer: 8 * 1024 * 1024 }, (_e, out) =>
      resolve(out ?? ''),
    ),
  );

/**
 * Keeps agent CLIs from eating the computer's memory (D64). Agent CLIs grow over a long session and one
 * stays loaded for every open chat, so idle ones are closed (the chat stays; the next message resumes the
 * CLI with its history) and one that has grown past the limit is restarted the same way as soon as it idles.
 */
export class MemoryGuard {
  readonly #deps: MemoryGuardDeps;
  readonly #warned = new Set<string>();
  #timer: NodeJS.Timeout | undefined;
  #busy = false;

  constructor(deps: MemoryGuardDeps) {
    this.#deps = deps;
  }

  start(everyMs = MEMORY_CHECK_MS): void {
    if (process.platform === 'win32') return; // no `ps`
    // A check that fails (a session closed under it) is retried a minute later anyway.
    this.#timer = setInterval(() => void this.check().catch(() => {}), everyMs);
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
  }

  async check(): Promise<void> {
    const limits = this.#deps.limits();
    const procs = this.#deps.processes();
    if (this.#busy || procs.length === 0 || (limits.idleSleepMin <= 0 && limits.memoryLimitMb <= 0)) return;
    this.#busy = true;
    try {
      const out = await (this.#deps.ps ?? ps)();
      const now = (this.#deps.now ?? Date.now)();
      for (const { session, pid } of procs) {
        const mb = treeMb(out, pid);
        const action = memoryAction(session, mb, limits, now);
        if (action === 'sleep-large') {
          await this.#deps.sleep(
            session.id,
            `This agent's process had grown to ${size(mb)}, so it was closed to free memory. Your next message starts it again with the same conversation.`,
          );
          this.#warned.delete(session.id);
        } else if (action === 'sleep-idle')
          await this.#deps.sleep(
            session.id,
            `Idle for ${limits.idleSleepMin} minutes: the agent's process was closed to free ${size(mb)} of memory. Your next message starts it again with the same conversation.`,
            limits.idleSleepMin * 60_000,
          );
        else if (action === 'warn' && !this.#warned.has(session.id)) {
          this.#warned.add(session.id);
          this.#deps.warn(
            session.id,
            `This agent's process is using ${size(mb)} of memory. It is not stopped while it works; it restarts with a fresh process once it is idle.`,
          );
        }
      }
    } finally {
      this.#busy = false;
    }
  }
}
