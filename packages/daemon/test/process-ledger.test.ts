import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentProcesses } from '../src/modules/sessions/agentProcesses.ts';
import { holdingOf, type Known, mbOf, parsePs } from '../src/modules/sessions/processLedger.ts';

const T0 = 'Tue Dec 15 10:00:00 2026';
/** One `ps` line in the PS_ARGS columns. */
const row = (pid: number, ppid: number, pgid: number, kb: number, command = 'node', started = T0) =>
  `${String(pid).padStart(5)} ${String(ppid).padStart(5)} ${String(pgid).padStart(5)} ${String(kb).padStart(7)} ${started} ${command}`;
const pids = (procs: { pid: number }[]) => procs.map((p) => p.pid).sort((a, b) => a - b);

describe('parsePs', () => {
  it('reads pid, parent, group, memory, start time and command; skips what is not a process line', () => {
    const out = [row(100, 1, 100, 409600, '/usr/bin/node /x/vitest.mjs run'), 'junk', ''].join('\n');
    expect(parsePs(out)).toEqual([
      {
        pid: 100,
        ppid: 1,
        pgid: 100,
        rssKb: 409600,
        started: T0,
        command: '/usr/bin/node /x/vitest.mjs run',
      },
    ]);
  });
  it('reads a single-digit day, which ps pads with a second space', () => {
    const [p] = parsePs('  7 1 7 10 Tue Dec  1 09:00:00 2026 sleep 5');
    expect(p).toMatchObject({ pid: 7, started: 'Tue Dec 1 09:00:00 2026', command: 'sleep 5' });
  });
});

describe('holdingOf', () => {
  const skip = new Set([50]);
  it('finds the CLI and everything it started', () => {
    const procs = parsePs(
      [row(100, 50, 100, 1000), row(101, 100, 101, 2000), row(102, 101, 101, 3000), row(200, 1, 200, 9)].join(
        '\n',
      ),
    );
    const known: Known = { root: 100, groups: new Set() };
    const h = holdingOf(procs, known, skip);
    expect(pids(h.tree)).toEqual([100, 101, 102]);
    expect(h.orphans).toEqual([]);
    expect([...known.groups].sort()).toEqual([100, 101]);
  });

  it('keeps a process whose parent died: it has left the tree but not its group', () => {
    const known: Known = { root: 100, groups: new Set() };
    // A test runner (102) under a shell (101) under the CLI.
    holdingOf(
      parsePs([row(100, 50, 100, 1), row(101, 100, 101, 1), row(102, 101, 101, 1)].join('\n')),
      known,
      skip,
    );
    // The shell was killed: the runner now belongs to launchd, and has started workers of its own.
    const later = parsePs(
      [row(100, 50, 100, 1024), row(102, 1, 101, 2048), row(103, 102, 101, 4096), row(300, 1, 300, 9)].join(
        '\n',
      ),
    );
    const h = holdingOf(later, known, skip);
    expect(pids(h.tree)).toEqual([100]);
    expect(pids(h.orphans)).toEqual([102, 103]);
    expect(mbOf(h.orphans)).toBe(6);
  });

  it('follows a child of an orphan into a group of its own', () => {
    const known: Known = { root: 100, groups: new Set([101]) };
    const procs = parsePs([row(102, 1, 101, 1), row(103, 102, 103, 1), row(104, 103, 103, 1)].join('\n'));
    const h = holdingOf(procs, known, skip);
    expect(pids(h.orphans)).toEqual([102, 103, 104]);
    expect(known.groups.has(103)).toBe(true);
  });

  it('still finds what a dead CLI left, and forgets a group once it is empty', () => {
    const known: Known = { root: 100, groups: new Set([100, 101]) };
    const h = holdingOf(parsePs([row(102, 1, 101, 1)].join('\n')), known, skip);
    expect(h.tree).toEqual([]);
    expect(pids(h.orphans)).toEqual([102]);
    expect([...known.groups]).toEqual([101]);
    // Later an unrelated process gets the id 100 as its group: it is not ours.
    const h2 = holdingOf(parsePs([row(100, 1, 100, 1)].join('\n')), known, skip);
    expect(h2.orphans).toEqual([]);
  });

  it('never takes the daemon own group for an agent group', () => {
    // A CLI that was not given a group of its own shares the daemon's (50), like every other CLI.
    const procs = parsePs([row(100, 50, 50, 1), row(101, 100, 50, 1), row(400, 50, 50, 1)].join('\n'));
    const h = holdingOf(procs, { root: 100, groups: new Set() }, skip);
    expect(pids(h.tree)).toEqual([100, 101]);
    expect(h.orphans).toEqual([]);
  });

  it('does not take a reused process id for the CLI', () => {
    const known: Known = { root: 100, groups: new Set(), started: T0 };
    const procs = parsePs(
      [row(100, 1, 100, 1, 'other', 'Tue Dec 15 11:11:11 2026'), row(101, 100, 100, 1)].join('\n'),
    );
    expect(holdingOf(procs, known, skip)).toEqual({ tree: [], orphans: [] });
  });
});

describe('AgentProcesses', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
  });
  async function setup(initial: string[]) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'held-'));
    dirs.push(dir);
    const file = path.join(dir, 'agent-processes.json');
    const state = { ps: initial };
    const kills: string[] = [];
    const log = { info() {}, warn() {}, error() {}, debug() {} };
    const make = () =>
      new AgentProcesses({
        file,
        log: log as never,
        ps: async () => state.ps.join('\n'),
        kill: (pid, sig) => void kills.push(`${sig} ${pid}`),
        selfGroup: 50,
        graceMs: 5,
      });
    return { held: make(), make, state, kills, file };
  }

  it('measures a running CLI and leaves it alone', async () => {
    const { held, kills } = await setup([row(100, 50, 100, 1024), row(101, 100, 101, 2048)]);
    const holdings = await held.scan([{ sessionId: 'a', pid: 100 }]);
    expect(mbOf(holdings.get('a')?.tree ?? [])).toBe(3);
    expect(kills).toEqual([]);
  });

  it('stops what a closed CLI left behind: first asked, then killed if it stays', async () => {
    const { held, state, kills } = await setup([
      row(100, 50, 100, 1),
      row(101, 100, 101, 1),
      row(102, 101, 101, 1),
      row(200, 1, 200, 1),
    ]);
    await held.scan([{ sessionId: 'a', pid: 100 }]);
    // The CLI was closed; its shell died with it, the runner did not.
    state.ps = [row(102, 1, 101, 1), row(200, 1, 200, 1)];
    await held.scan([]);
    expect(kills).toEqual(['SIGTERM 102']);
    await held.stop();
    expect(kills).toContain('SIGKILL 102');
    expect(kills.some((k) => k.endsWith(' 200'))).toBe(false);
  });

  it('stops the old processes when a session gets a new CLI', async () => {
    const { held, state, kills } = await setup([row(100, 50, 100, 1), row(101, 100, 101, 1)]);
    await held.scan([{ sessionId: 'a', pid: 100 }]);
    state.ps = [row(101, 1, 101, 1), row(300, 50, 300, 1), row(301, 300, 301, 1)];
    const holdings = await held.scan([{ sessionId: 'a', pid: 300 }]);
    expect(kills).toEqual(['SIGTERM 101']);
    expect(pids(holdings.get('a')?.tree ?? [])).toEqual([300, 301]);
  });

  it('stops only the orphans of a running session when asked', async () => {
    const { held, state, kills } = await setup([
      row(100, 50, 100, 1),
      row(101, 100, 101, 1),
      row(102, 101, 101, 1),
    ]);
    await held.scan([{ sessionId: 'a', pid: 100 }]);
    state.ps = [row(100, 50, 100, 1), row(102, 1, 101, 1), row(110, 100, 110, 1)];
    await held.scan([{ sessionId: 'a', pid: 100 }]);
    expect(pids(await held.stopOrphans('a'))).toEqual([102]);
    expect(kills).toEqual(['SIGTERM 102']);
  });

  it('after a crash the next start stops what is still running, but not a reused process id', async () => {
    const first = await setup([row(100, 50, 100, 1), row(101, 100, 101, 1), row(102, 100, 102, 1)]);
    await first.held.scan([{ sessionId: 'a', pid: 100 }]);
    expect(JSON.parse(await readFile(first.file, 'utf8')).procs).toHaveLength(3);
    // The daemon was killed. On the next start 101 is still there; 102's id now names another process.
    first.state.ps = [row(101, 1, 101, 1), row(102, 1, 102, 1, 'other', 'Tue Dec 15 12:00:00 2026')];
    const next = first.make();
    next.start();
    await next.scan([]);
    expect(first.kills).toEqual(['SIGTERM 101']);
    expect(JSON.parse(await readFile(first.file, 'utf8'))).toEqual({ procs: [] });
  });

  it('an unreadable list from the last run does not stop the daemon from starting', async () => {
    const { held, file, kills } = await setup([]);
    await writeFile(file, 'not json');
    held.start();
    await held.scan([]);
    expect(kills).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')(
    'with real processes: what a killed CLI had started is found and stopped',
    async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'held-real-'));
      dirs.push(dir);
      const log = { info() {}, warn() {}, error() {}, debug() {} };
      const held = new AgentProcesses({ file: path.join(dir, 'p.json'), log: log as never, graceMs: 200 });
      // The "CLI": a shell in its own group that starts two long-running children.
      const cli = spawn('sh', ['-c', 'sleep 300 & sleep 301 & wait'], { detached: true, stdio: 'ignore' });
      const root = cli.pid as number;
      const alive = (pid: number) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      let kids: number[] = [];
      try {
        const deadline = Date.now() + 5000;
        while (kids.length < 2 && Date.now() < deadline) {
          const h = (await held.scan([{ sessionId: 'a', pid: root }])).get('a');
          kids = (h?.tree ?? []).map((p) => p.pid).filter((pid) => pid !== root);
          if (kids.length < 2) await new Promise((r) => setTimeout(r, 50));
        }
        expect(kids).toHaveLength(2);
        // Only the CLI is killed, as when it crashes: its children are handed to the system and live on.
        const gone = new Promise((r) => cli.once('exit', r));
        process.kill(root, 'SIGKILL');
        await gone;
        expect(kids.every(alive)).toBe(true);
        await held.stop();
        const until = Date.now() + 5000;
        while (kids.some(alive) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
        expect(kids.some(alive)).toBe(false);
      } finally {
        for (const pid of [root, ...kids]) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {}
        }
      }
    },
    15_000,
  );
});
