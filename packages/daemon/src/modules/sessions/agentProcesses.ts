import { execFile } from 'node:child_process';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import type { Logger } from '../../core/log.ts';
import {
  type Holding,
  holdingOf,
  type Known,
  type Proc,
  PS_ARGS,
  parsePs,
  sameProc,
} from './processLedger.ts';

/** How long a process gets to exit after SIGTERM before it is killed. */
export const KILL_GRACE_MS = 2_000;

export interface AgentProcessesDeps {
  /** `<dataDir>/agent-processes.json`: what the agents hold, so the next start can stop what a crash left. */
  file: string;
  log: Logger;
  /** `ps` output in the `PS_ARGS` columns. Tests script it. */
  ps?: () => Promise<string>;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  /** The daemon's own process group: never an agent's. */
  selfGroup?: number;
  graceMs?: number;
}

const ps = (): Promise<string> =>
  new Promise((resolve) =>
    execFile(
      'ps',
      PS_ARGS,
      { timeout: 8000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } },
      (_e, out) => resolve(out ?? ''),
    ),
  );

const kill = (pid: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(pid, signal);
  } catch {
    // already gone, or not ours to signal
  }
};

type Saved = { procs: Pick<Proc, 'pid' | 'started'>[] };

/**
 * The processes every agent holds (D77): measured for the memory guard, and stopped when nobody uses them
 * any more. Whatever belonged to a CLI that is gone (closed, put to sleep, archived, crashed, replaced by a
 * restart) is stopped at the next scan; what a killed daemon left behind is stopped at the next start.
 */
export class AgentProcesses {
  readonly #deps: AgentProcessesDeps;
  readonly #known = new Map<string, Known>();
  /** CLIs that are gone: kept until nothing of theirs is left. */
  #released: Known[] = [];
  #holdings = new Map<string, Holding>();
  readonly #stopping = new Set<Promise<void>>();
  /** Processes that were asked to exit and have not been killed yet. */
  readonly #going = new Set<string>();
  #saved = '';
  #ready: Promise<void> = Promise.resolve();

  constructor(deps: AgentProcessesDeps) {
    this.#deps = deps;
  }

  /** The daemon's own group, read from the same `ps` output (Node cannot ask for it). */
  #skip(procs: readonly Proc[]): Set<number> {
    const own = this.#deps.selfGroup ?? procs.find((p) => p.pid === process.pid)?.pgid ?? process.pid;
    return new Set([own]);
  }

  async #read(): Promise<Proc[]> {
    return parsePs(await (this.#deps.ps ?? ps)());
  }

  /**
   * TERM now, KILL after the grace time for the ones that are still the same process. A process already
   * on its way out is not signalled again by the scans in between.
   */
  #stop(all: readonly Proc[], graceMs = this.#deps.graceMs ?? KILL_GRACE_MS): Promise<void> {
    const key = (p: Proc) => `${p.pid} ${p.started}`;
    const procs = all.filter((p) => !this.#going.has(key(p)));
    if (procs.length === 0) return Promise.resolve();
    const send = this.#deps.kill ?? kill;
    for (const p of procs) {
      this.#going.add(key(p));
      send(p.pid, 'SIGTERM');
    }
    const done = new Promise<void>((resolve) => {
      const timer = setTimeout(async () => {
        const alive = await this.#read().catch(() => [] as Proc[]);
        for (const p of procs) if (alive.some((a) => sameProc(a, p))) send(p.pid, 'SIGKILL');
        resolve();
      }, graceMs);
      timer.unref();
    }).finally(() => {
      for (const p of procs) this.#going.delete(key(p));
      this.#stopping.delete(done);
    });
    this.#stopping.add(done);
    return done;
  }

  /** Stop what a daemon that was killed (a crash or a forced quit) left running. */
  start(): void {
    this.#ready = (async () => {
      const saved = await readJson<Saved>(this.#deps.file, { procs: [] }).catch(() => ({ procs: [] }));
      const listed = Array.isArray(saved?.procs) ? saved.procs : [];
      if (listed.length === 0) return;
      const alive = await this.#read();
      const left = alive.filter((a) => listed.some((s) => sameProc(a, s)));
      if (left.length) {
        this.#deps.log.info('stopping processes left by the last run', {
          count: left.length,
          mb: Math.round(left.reduce((kb, p) => kb + p.rssKb, 0) / 1024),
        });
        void this.#stop(left);
      }
      await this.#save([]);
    })().catch((e) => this.#deps.log.warn('could not clean up after the last run', { error: String(e) }));
  }

  async #save(procs: readonly Proc[]): Promise<void> {
    const value: Saved = { procs: procs.map(({ pid, started }) => ({ pid, started })) };
    const text = JSON.stringify(value);
    if (text === this.#saved) return;
    this.#saved = text;
    await writeJson(this.#deps.file, value).catch((e) =>
      this.#deps.log.warn('could not save the agent process list', { error: String(e) }),
    );
  }

  /**
   * Measure. `roots`: the CLIs running now. Whatever belonged to a CLI that is no longer listed is
   * stopped. Returns what each listed session holds.
   */
  async scan(
    roots: readonly { sessionId: string; pid: number }[],
    graceMs?: number,
  ): Promise<Map<string, Holding>> {
    await this.#ready;
    const procs = await this.#read();
    const byPid = new Map(procs.map((p) => [p.pid, p]));
    const listed = new Set(roots.map((r) => r.sessionId));
    for (const [id, known] of this.#known) {
      if (listed.has(id)) continue;
      this.#released.push(known);
      this.#known.delete(id);
    }
    for (const { sessionId, pid } of roots) {
      const known = this.#known.get(sessionId);
      const now = byPid.get(pid);
      // Another process id, or the same id handed to a new process: the CLI we knew is gone.
      const same = known && known.root === pid && (!known.started || !now || known.started === now.started);
      if (same) {
        if (now && !known.started) known.started = now.started;
        continue;
      }
      if (known) this.#released.push(known);
      this.#known.set(sessionId, { root: pid, groups: new Set(), ...(now ? { started: now.started } : {}) });
    }
    const skip = this.#skip(procs);
    const holdings = new Map<string, Holding>();
    const held: Proc[] = [];
    for (const [id, known] of this.#known) {
      const h = holdingOf(procs, known, skip);
      holdings.set(id, h);
      held.push(...h.tree, ...h.orphans);
    }
    const mine = new Set(held.map((p) => p.pid));
    const leftovers: Proc[] = [];
    this.#released = this.#released.filter((known) => {
      const h = holdingOf(procs, known, skip);
      // A process a running CLI also reaches stays with that CLI.
      const left = [...h.tree, ...h.orphans].filter((p) => !mine.has(p.pid));
      leftovers.push(...left);
      return left.length > 0;
    });
    if (leftovers.length) {
      this.#deps.log.info('stopping processes of closed agents', { count: leftovers.length });
      void this.#stop(leftovers, graceMs);
    }
    this.#holdings = holdings;
    await this.#save([...held, ...leftovers]);
    return holdings;
  }

  /** Stop the processes of this session that no longer hang under its CLI. Returns them. */
  async stopOrphans(sessionId: string): Promise<Proc[]> {
    const orphans = this.#holdings.get(sessionId)?.orphans ?? [];
    void this.#stop(orphans);
    return orphans;
  }

  /**
   * Shutdown: every CLI is closed by now, so everything still listed is a leftover. Waits for the kills,
   * with a short grace: the app gives the daemon five seconds in all (and the list is on disk until then).
   */
  async stop(): Promise<void> {
    await this.scan([], Math.min(this.#deps.graceMs ?? KILL_GRACE_MS, 1_000)).catch((e) =>
      this.#deps.log.warn('last process scan failed', { error: String(e) }),
    );
    await Promise.all([...this.#stopping]);
    await this.#save([]);
  }
}
