import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentProcesses } from '../src/modules/sessions/agentProcesses.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import {
  largest,
  MemoryGuard,
  type MemoryGuardDeps,
  type MemoryLimits,
  memoryAction,
} from '../src/modules/sessions/memoryGuard.ts';
import { parsePs } from '../src/modules/sessions/processLedger.ts';
import { testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { fakeBackend } from './support/fakeBackend.ts';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const T0 = 'Tue Dec 15 10:00:00 2026';
const row = (pid: number, ppid: number, pgid: number, kb: number, command = 'node') =>
  `${pid} ${ppid} ${pgid} ${kb} ${T0} ${command}`;
/** The CLI (100) with a shell (101) and a runner (102); 200 is somebody else's. 550 MB in all. */
const PS = [
  row(100, 50, 100, 409600, 'claude'),
  row(101, 100, 101, 102400, 'zsh'),
  row(102, 101, 101, 51200),
  row(200, 1, 200, 999999),
];

describe('memoryAction', () => {
  const limits = { idleSleepMin: 30, memoryLimitMb: 2048, memoryStopMb: 6144 };
  const now = Date.parse('2026-12-14T12:00:00Z');
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString();
  const use = (mb: number, orphanMb = 0) => ({ mb, orphanMb });
  it('sleeps an idle agent after the idle time, or at once when it is over the limit', () => {
    expect(memoryAction({ state: 'idle', updatedAt: at(5) }, use(500), limits, now)).toBe('none');
    expect(memoryAction({ state: 'idle', updatedAt: at(31) }, use(500), limits, now)).toBe('sleep-idle');
    expect(memoryAction({ state: 'idle', updatedAt: at(1) }, use(3000), limits, now)).toBe('sleep-large');
  });
  it('short on memory: an idle agent sleeps after five minutes, at once when it is critical', () => {
    const idle = (min: number) => ({ state: 'idle' as const, updatedAt: at(min) });
    expect(memoryAction(idle(1), use(500), limits, now, 'warn')).toBe('none');
    expect(memoryAction(idle(6), use(500), limits, now, 'warn')).toBe('sleep-pressure');
    expect(memoryAction(idle(1), use(500), limits, now, 'critical')).toBe('sleep-pressure');
  });
  it('a working agent under twice the limit is left alone', () => {
    expect(memoryAction({ state: 'running', updatedAt: at(90) }, use(3000), limits, now)).toBe('none');
    expect(memoryAction({ state: 'running', updatedAt: at(90) }, use(3000, 900), limits, now)).toBe('none');
  });
  it('over twice the limit: leftovers are stopped first, otherwise the agent is told', () => {
    expect(memoryAction({ state: 'running', updatedAt: at(90) }, use(5000), limits, now)).toBe('warn');
    expect(memoryAction({ state: 'waiting', updatedAt: at(90) }, use(5000), limits, now)).toBe('warn');
    expect(memoryAction({ state: 'running', updatedAt: at(90) }, use(5000, 900), limits, now)).toBe('reap');
  });
  it('over the stop limit: leftovers first, then a restart', () => {
    expect(memoryAction({ state: 'running', updatedAt: at(1) }, use(7000, 900), limits, now)).toBe('reap');
    expect(memoryAction({ state: 'running', updatedAt: at(1) }, use(7000), limits, now)).toBe('restart');
  });
  it('a working agent loses its leftovers when the computer is short on memory', () => {
    expect(memoryAction({ state: 'running', updatedAt: at(1) }, use(900, 300), limits, now, 'warn')).toBe(
      'reap',
    );
    expect(memoryAction({ state: 'running', updatedAt: at(1) }, use(900), limits, now, 'critical')).toBe(
      'none',
    );
  });
  it('does nothing when the settings are off, and never touches a stopped or starting session', () => {
    const off = { idleSleepMin: 0, memoryLimitMb: 0, memoryStopMb: 0 };
    expect(memoryAction({ state: 'idle', updatedAt: at(600) }, use(9000), off, now, 'critical')).toBe('none');
    expect(memoryAction({ state: 'running', updatedAt: at(600) }, use(9000), off, now)).toBe('none');
    expect(memoryAction({ state: 'starting', updatedAt: at(600) }, use(9000), limits, now)).toBe('none');
  });
});

describe('largest', () => {
  it('names what uses the memory, largest first', () => {
    const procs = parsePs(
      [
        row(1, 0, 1, 2048, '/usr/bin/node /x/vitest.mjs'),
        row(2, 0, 2, 2048, 'node w'),
        row(3, 0, 3, 1024, 'esbuild --serve'),
      ].join('\n'),
    );
    expect(largest(procs)).toBe('2 × node (4 MB), 1 × esbuild (1 MB)');
  });

  it('names an app with a space in its path, and a process that is exiting', () => {
    const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless';
    const procs = parsePs([row(1, 0, 1, 2048, chrome), row(2, 0, 2, 1024, '(git)')].join('\n'));
    expect(largest(procs)).toBe('1 × Google Chrome (2 MB), 1 × git (1 MB)');
    const others = parsePs(
      [
        row(1, 0, 1, 2048, '/Users/u/Library/Application Support/Tool/bin/server --port 1'),
        row(2, 0, 2, 512, '/usr/bin/node /Applications/Some.app/Contents/main.js'),
        row(3, 0, 3, 512, '/usr/bin/node dist/Foo.app/Contents/main.js'),
      ].join('\n'),
    );
    expect(largest(others)).toBe('1 × server (2 MB), 2 × node (1 MB)');
  });
});

describe('putting an agent to sleep', () => {
  async function setup() {
    const { ctx, bus, dataDir, settings } = await testContext();
    const sessions = new LiveSessionRegistry({ dataDir, settings, log: ctx.log, bus });
    await sessions.load();
    const { backend, lives, starts } = fakeBackend();
    const probe = backend.probe;
    backend.probe = async () => {
      const info = await probe();
      return { ...info, capabilities: { ...info.capabilities, resume: true } };
    };
    sessions.registerBackend(backend);
    cleanups.push(() => sessions.stopAll());
    const s = await sessions.create({ repoId: 'repo', cwd: dataDir, provider: 'codex' });
    await sessions.waitFor(s.id, ['idle']);
    lives[0]?.sink.externalId('saved-id');
    Object.assign(lives[0] as object, { pid: 100 });
    return { sessions, lives, starts, id: s.id, guardFor: guardFor(sessions, dataDir, ctx.log) };
  }

  /** A guard on the real registry with a scripted `ps`: `state.ps` is what the computer runs right now. */
  const guardFor =
    (sessions: LiveSessionRegistry, dataDir: string, log: unknown) =>
    (limits: Partial<MemoryLimits>, more: Partial<MemoryGuardDeps> = {}) => {
      const state = { ps: PS };
      const kills: string[] = [];
      const held = new AgentProcesses({
        file: path.join(dataDir, 'agent-processes.json'),
        log: log as never,
        ps: async () => state.ps.join('\n'),
        kill: (pid, sig) => void kills.push(`${sig} ${pid}`),
        selfGroup: 50,
        graceMs: 5,
      });
      const guard = new MemoryGuard({
        processes: () => sessions.processes(),
        sleep: (sid, note, min) => sessions.sleep(sid, note, min),
        warn: (sid, text) => sessions.memoryWarning(sid, text),
        tell: (sid, text) => sessions.prompt(sid, text, 'desktop'),
        tellWorking: (sid, text) => sessions.tellWorking(sid, text),
        halt: (sid, note, resume) => sessions.haltForMemory(sid, note, resume),
        cancel: (sid) => sessions.cancel(sid),
        limits: () => ({ idleSleepMin: 30, memoryLimitMb: 2048, memoryStopMb: 6144, ...limits }),
        scan: (roots) => held.scan(roots),
        settled: () => held.settled(),
        stopOrphans: (sid) => held.stopOrphans(sid),
        pressure: async () => 'normal',
        ...more,
      });
      return { guard, state, kills, held };
    };

  it.skipIf(process.platform === 'win32')('a check that fails does not end the checking', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    let scans = 0;
    const { guardFor } = await setup();
    const { guard } = guardFor(
      {},
      {
        scan: async () => {
          scans += 1;
          if (scans === 1) throw new Error('session closed under it');
          return new Map();
        },
      },
    );
    cleanups.push(async () => {
      guard.stop();
      process.off('unhandledRejection', unhandled);
    });
    guard.start(5);
    await eventually(() => scans >= 3);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('closes the idle CLI, keeps the chat, and the next message resumes the same conversation', async () => {
    const { sessions, lives, starts, id, guardFor } = await setup();
    const { guard, state, kills } = guardFor({ memoryLimitMb: 400 });
    // Closing the CLI takes its shell with it; the runner it had started stays behind.
    Object.assign(lives[0] as object, {
      close: async () => {
        (lives[0] as { closes: number }).closes++;
        state.ps = [row(102, 1, 101, 51200), row(200, 1, 200, 999999)];
      },
    });
    await guard.check();
    expect(lives[0]?.closes).toBe(1);
    expect(sessions.processes()).toEqual([]);
    expect(sessions.get(id)).toMatchObject({ state: 'idle', statusLine: 'asleep' });
    const notes = sessions.items(id).flatMap((i) => (i.kind === 'system' ? [i] : []));
    expect(notes.at(-1)).toMatchObject({ level: 'info', code: 'asleep' });
    expect(notes.at(-1)?.text).toContain('550 MB');
    expect(notes.some((n) => n.code === 'crashed')).toBe(false);
    // What the closed CLI left running is stopped in the same check; nobody else's process is touched.
    // (This one never exits, so on a slow computer the SIGKILL after the 5 ms grace may already be in.)
    expect(kills[0]).toBe('SIGTERM 102');
    expect(kills.every((k) => k.endsWith(' 102'))).toBe(true);

    await sessions.prompt(id, 'carry on', 'desktop');
    expect(starts.at(-1)?.resumeExternalId).toBe('saved-id');
    expect(lives[1]?.prompts.map((p) => p.text)).toEqual(['carry on']);
  });

  it('a working agent far over the limit is told once to clean up, and so is the user; nothing is stopped', async () => {
    const { sessions, lives, id, guardFor } = await setup();
    lives[0]?.sink.state('running');
    const { guard, kills } = guardFor({ memoryLimitMb: 200, memoryStopMb: 0 });
    await guard.check();
    await guard.check();
    expect(lives[0]?.closes).toBe(0);
    expect(kills).toEqual([]);
    const warnings = sessions.items(id).filter((i) => i.kind === 'system' && i.code === 'memory');
    expect(warnings).toHaveLength(1);
    const told = lives[0]?.prompts.map((p) => p.text) ?? [];
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('550 MB');
    expect(told[0]).toContain('Stop the ones you no longer need');
  });

  it('a working agent over the limit loses the processes it left behind, and only those', async () => {
    const { sessions, lives, id, guardFor } = await setup();
    lives[0]?.sink.state('running');
    const { guard, state, kills } = guardFor({ memoryLimitMb: 200 });
    await guard.check(); // sees the runner under its shell
    // The shell is gone, the runner stays; a new tool call (110) is running.
    state.ps = [
      row(100, 50, 100, 409600, 'claude'),
      row(102, 1, 101, 51200),
      row(110, 100, 110, 1024),
      row(200, 1, 200, 9),
    ];
    await guard.check();
    expect(kills).toEqual(['SIGTERM 102']);
    expect(lives[0]?.closes).toBe(0);
    const notes = sessions
      .items(id)
      .flatMap((i) => (i.kind === 'system' && i.code === 'memory' ? [i.text] : []));
    expect(notes.at(-1)).toContain(
      '1 background process this agent had started and left running was stopped',
    );
    // The agent may have been using it: it is told what is gone, but not again at every check.
    const told = () => (lives[0]?.prompts ?? []).filter((p) => p.text.includes('the app stopped'));
    expect(told()).toHaveLength(1);
    expect(told()[0]?.text).toContain('1 × node (50 MB)');
    await guard.check();
    expect(told()).toHaveLength(1);
  });

  it('an agent that finishes during the check is not woken by the note about its leftovers', async () => {
    const { sessions, lives, id, guardFor } = await setup();
    lives[0]?.sink.state('running');
    const { guard, state, kills } = guardFor(
      { memoryLimitMb: 2048 },
      {
        pressure: async () => {
          if (state.ps !== PS) lives[0]?.sink.state('idle');
          return 'warn';
        },
      },
    );
    await guard.check();
    state.ps = [row(100, 50, 100, 409600, 'claude'), row(102, 1, 101, 51200)];
    await guard.check();
    expect(kills).toEqual(['SIGTERM 102']);
    expect(sessions.get(id)?.state).toBe('idle');
    expect(lives[0]?.prompts).toEqual([]);
  });

  it('a working agent that stays over the stop limit is restarted with its conversation and told why', async () => {
    const { sessions, lives, starts, id, guardFor } = await setup();
    lives[0]?.sink.state('running');
    const { guard, state, kills } = guardFor({ memoryLimitMb: 100, memoryStopMb: 500 });
    Object.assign(lives[0] as object, {
      close: async () => {
        (lives[0] as { closes: number }).closes++;
        state.ps = [row(102, 1, 101, 51200), row(200, 1, 200, 999999)];
      },
    });
    await guard.check();
    // One reading over the limit is not enough: a test run may just be ending.
    expect(lives[0]?.closes).toBe(0);
    await guard.check();
    expect(lives[0]?.closes).toBe(1);
    // Asked to exit and, still there after the grace time, killed: all before the new CLI was started.
    // (The scripted process list never lets 102 go, so a later scan asks again.)
    expect(kills.slice(0, 2)).toEqual(['SIGTERM 102', 'SIGKILL 102']);
    expect(starts.at(-1)?.resumeExternalId).toBe('saved-id');
    expect(lives[1]?.prompts).toHaveLength(1);
    expect(lives[1]?.prompts[0]?.text).toContain('restarted you with the same conversation');
    expect(lives[1]?.prompts[0]?.text).toContain('550 MB');
    const notes = sessions.items(id).flatMap((i) => (i.kind === 'system' ? [i] : []));
    expect(notes.some((n) => n.code === 'memory' && n.text.includes('restarted'))).toBe(true);
    expect(notes.some((n) => n.code === 'crashed')).toBe(false);
    expect(['starting', 'running']).toContain(sessions.get(id)?.state);
  });

  it('a Stop from the user while the agent is being restarted wins: no new CLI, no continue message', async () => {
    const { sessions, lives, starts, id, guardFor } = await setup();
    lives[0]?.sink.state('running');
    const { guard, state, kills } = guardFor({ memoryLimitMb: 100, memoryStopMb: 500 });
    const started = starts.length;
    Object.assign(lives[0] as object, {
      close: async () => {
        (lives[0] as { closes: number }).closes++;
        state.ps = [row(102, 1, 101, 51200)];
        // The CLI takes a moment to close, and the user presses Stop in that moment.
        await sessions.cancel(id);
      },
    });
    await guard.check();
    await guard.check();
    expect(lives[0]?.closes).toBe(1);
    expect(starts).toHaveLength(started);
    expect(lives).toHaveLength(1);
    expect(sessions.get(id)).toMatchObject({ state: 'idle', statusLine: 'stopped' });
    // What the closed CLI had started is still stopped.
    expect(kills).toContain('SIGTERM 102');
    const notes = sessions
      .items(id)
      .flatMap((i) => (i.kind === 'system' && i.code === 'memory' ? [i.text] : []));
    expect(notes.some((n) => n.includes('restarted'))).toBe(false);
  });

  it('the third time within an hour the agent stays stopped and waits for the user', async () => {
    const { sessions, lives, id, guardFor } = await setup();
    const { guard, state } = guardFor({ memoryLimitMb: 100, memoryStopMb: 500 });
    for (let round = 0; round < 3; round++) {
      const live = lives.at(-1);
      live?.sink.externalId('saved-id');
      Object.assign(live as object, { pid: 100 });
      live?.sink.state('running');
      state.ps = PS;
      await guard.check();
      await guard.check();
      expect(live?.closes).toBe(1);
    }
    expect(lives).toHaveLength(3);
    expect(sessions.get(id)).toMatchObject({ state: 'idle', statusLine: 'stopped' });
    const last = sessions
      .items(id)
      .flatMap((i) => (i.kind === 'system' && i.code === 'memory' ? [i.text] : []));
    expect(last.at(-1)).toContain('not restarted again');
  });

  it('when the computer runs out of memory the largest working agent restarts, even under its own limit', async () => {
    const { lives, starts, guardFor } = await setup();
    const { guard, state } = guardFor(
      { memoryLimitMb: 2048, memoryStopMb: 0 },
      { pressure: async () => 'critical' },
    );
    state.ps = [row(100, 50, 100, 3 * 1024 * 1024, 'claude')];
    lives[0]?.sink.state('running');
    await guard.check();
    await guard.check();
    expect(lives[0]?.closes).toBe(1);
    expect(starts.at(-1)?.resumeExternalId).toBe('saved-id');
    expect(lives[1]?.prompts[0]?.text).toContain('the computer ran out of memory');
  });

  it('does not sleep a session that cannot resume', async () => {
    const { sessions, lives, id } = await setup();
    lives[0]?.sink.externalId('');
    expect(await sessions.sleep(id, 'note')).toBe(false);
    expect(lives[0]?.closes).toBe(0);
  });

  it('does not sleep a CLI that holds an unsent draft, or one that was just handed a message', async () => {
    const { sessions, lives, id } = await setup();
    Object.assign(lives[0] as object, { canSleep: async () => false });
    expect(await sessions.sleep(id, 'note')).toBe(false);
    Object.assign(lives[0] as object, { canSleep: async () => true });
    // A prompt was handed over a moment ago (it may still be on its way into the CLI).
    await sessions.prompt(id, 'hello', 'desktop');
    lives[0]?.sink.state('idle');
    expect(await sessions.sleep(id, 'note')).toBe(false);
    expect(lives[0]?.closes).toBe(0);
  });

  it('does not sleep a CLI with a monitor or a background command', async () => {
    const { sessions, lives, id } = await setup();
    lives[0]?.sink.info({ background: 1 });
    expect(await sessions.sleep(id, 'note')).toBe(false);
    expect(lives[0]?.closes).toBe(0);
    lives[0]?.sink.info({ background: 0, lingering: 1 });
    expect(await sessions.sleep(id, 'note')).toBe(false);
    lives[0]?.sink.info({ lingering: 0 });
    expect(await sessions.sleep(id, 'note')).toBe(true);
  });

  it('checks the idle time again at the moment of closing', async () => {
    const { sessions, lives, id } = await setup();
    // The session was active a moment ago: thirty idle minutes have not passed, whatever the caller measured.
    expect(await sessions.sleep(id, 'note', 30 * 60_000)).toBe(false);
    expect(lives[0]?.closes).toBe(0);
    expect(await sessions.sleep(id, 'note', 0)).toBe(true);
  });

  it('a message during the close wins: no stale "asleep" status, and shutdown waits for the close', async () => {
    const { sessions, lives, id } = await setup();
    let finishClose = () => {};
    let closed = false;
    Object.assign(lives[0] as object, {
      close: () =>
        new Promise<void>((resolve) => {
          finishClose = () => {
            closed = true;
            resolve();
          };
        }),
    });
    const sleeping = sessions.sleep(id, 'note');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await sessions.prompt(id, 'carry on', 'desktop');
    const stopping = sessions.stopAll();
    let stopped = false;
    void stopping.then(() => {
      stopped = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(stopped).toBe(false);
    finishClose();
    await sleeping;
    await stopping;
    expect(closed).toBe(true);
    expect(sessions.items(id).some((i) => i.kind === 'system' && i.code === 'asleep')).toBe(false);
    expect(sessions.get(id)?.statusLine).not.toBe('asleep');
  });

  it('a sub-agent the CLI reports again leaves the archive and runs again in the same child session', async () => {
    const { sessions, lives, id } = await setup();
    const sink = lives[0]?.sink;
    const childId = sink?.subSession('agent-1', 'Resolve spec gaps') as string;
    sink?.childSink(childId).state('done');
    await sessions.archive(childId, true);
    expect(sessions.get(childId)).toMatchObject({ state: 'done', archived: true, parentId: id });

    // Its parent continued it (SendMessage): the backend names it again.
    expect(sink?.subSession('agent-1', 'Resolve spec gaps')).toBe(childId);
    const again = sessions.get(childId);
    expect(again?.state).toBe('running');
    expect(again?.archived).toBeUndefined();
    // And its sink is heard again (an archived session ignores its backend).
    sink?.childSink(childId).state('done');
    expect(sessions.get(childId)?.state).toBe('done');
    expect(sessions.list({ parentId: id })).toHaveLength(1);
  });
});
