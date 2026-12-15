/**
 * Which processes belong to which agent (D77). Pure: `ps` output in, sets of processes out.
 *
 * An agent CLI starts shells, test runners, dev servers and MCP servers. Following parent ids from the CLI
 * finds them only while every parent in between is alive: a test runner whose shell was killed, or anything
 * left behind when the CLI itself exits, is handed to launchd (parent 1) and drops out of that tree while
 * it keeps its memory. So the ledger also remembers the process groups it has seen under an agent. A
 * process keeps its group when its parent dies, and the system does not hand a group's id to a new
 * process while the group has members, so a remembered group is safe to follow until it is empty.
 */

export interface Proc {
  pid: number;
  ppid: number;
  pgid: number;
  /** Resident memory in KB. */
  rssKb: number;
  /** Start time as `ps` prints it: with the pid it names one process, even after the pid is reused. */
  started: string;
  command: string;
}

/** The columns `parsePs` reads, in order. `LC_ALL=C` keeps `lstart` in one shape. */
export const PS_ARGS = ['-axo', 'pid=,ppid=,pgid=,rss=,lstart=,args='];

const LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s*(.*)$/;

export function parsePs(out: string): Proc[] {
  const procs: Proc[] = [];
  for (const line of out.split('\n')) {
    const m = LINE.exec(line);
    if (!m) continue;
    procs.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      pgid: Number(m[3]),
      rssKb: Number(m[4]),
      started: (m[5] as string).replace(/\s+/g, ' '),
      command: (m[6] ?? '').trim(),
    });
  }
  return procs;
}

/** What the ledger remembers about one agent between scans. */
export interface Known {
  /** The CLI's process id. A new CLI for the same session is a new entry. */
  root: number;
  /** The CLI's start time once seen: the same id on another process is not this CLI. */
  started?: string;
  groups: Set<number>;
}

export interface Holding {
  /** The CLI and everything still reachable from it by parent id. */
  tree: Proc[];
  /** Processes of this agent that no longer hang under its CLI: their parent is gone. */
  orphans: Proc[];
}

export const mbOf = (procs: readonly Proc[]): number =>
  Math.round(procs.reduce((kb, p) => kb + p.rssKb, 0) / 1024);

/**
 * The processes of the agent whose CLI is `known.root`, and the groups to remember for the next scan
 * (`known.groups` is updated in place). `skipGroups`: groups that are never an agent's own (the daemon's,
 * which a CLI started without its own group would share).
 */
export function holdingOf(procs: readonly Proc[], known: Known, skipGroups: ReadonlySet<number>): Holding {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const kids = new Map<number, Proc[]>();
  const byGroup = new Map<number, Proc[]>();
  for (const p of procs) {
    kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p]);
    byGroup.set(p.pgid, [...(byGroup.get(p.pgid) ?? []), p]);
  }
  const usable = (pgid: number) => pgid > 1 && !skipGroups.has(pgid);

  const tree = new Map<number, Proc>();
  const all = new Map<number, Proc>();
  const todo: Proc[] = [];
  const add = (p: Proc, into?: Map<number, Proc>) => {
    into?.set(p.pid, p);
    if (all.has(p.pid)) return;
    all.set(p.pid, p);
    todo.push(p);
  };
  const drain = (into?: Map<number, Proc>) => {
    while (todo.length) {
      const p = todo.pop() as Proc;
      for (const child of kids.get(p.pid) ?? []) add(child, into);
    }
  };

  const root = byPid.get(known.root);
  if (root && (!known.started || root.started === known.started)) {
    add(root, tree);
    drain(tree);
  }
  // Groups seen under the CLI now or earlier, and whatever those processes started in turn.
  for (const p of tree.values()) if (usable(p.pgid)) known.groups.add(p.pgid);
  let grew = true;
  while (grew) {
    grew = false;
    for (const pgid of [...known.groups]) {
      for (const p of byGroup.get(pgid) ?? []) if (!all.has(p.pid)) add(p);
    }
    drain();
    for (const p of all.values()) {
      if (usable(p.pgid) && !known.groups.has(p.pgid)) {
        known.groups.add(p.pgid);
        grew = true;
      }
    }
  }
  // An empty group's id may be given to a new process: forget it.
  for (const pgid of [...known.groups]) if (!byGroup.has(pgid)) known.groups.delete(pgid);

  return { tree: [...tree.values()], orphans: [...all.values()].filter((p) => !tree.has(p.pid)) };
}

/** The same process as in an earlier scan (a reused pid has another start time). */
export const sameProc = (a: Pick<Proc, 'pid' | 'started'>, b: Pick<Proc, 'pid' | 'started'>): boolean =>
  a.pid === b.pid && a.started === b.started;
