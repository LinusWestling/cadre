// A spawned agent must be seen working before its parent is told it started. A child that never
// answers its task gets one relaunch of the same session; one that still does not start is marked,
// reported to the parent once, and makes `wait` return.
import type { SessionSummary, WaitSessionResult } from '@aieditor/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BackendSink } from '../src/modules/agents/backend.ts';
import { startFailure } from '../src/modules/hub/firstTurn.ts';
import { registerHub } from '../src/modules/hub/index.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { type FakeLive, fakeBackend } from './support/fakeBackend.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const reply = (sink: BackendSink) => async () => {
  sink.state('running');
  sink.item('append', { kind: 'agent', id: 'reply', at: new Date().toISOString(), text: 'On it.' });
};

async function setup(opts: { firstTurnMs?: number; stallMs?: number } = {}) {
  const { ctx, router, bus, dataDir, settings } = await testContext();
  const sessions = new LiveSessionRegistry({ dataDir, settings, log: ctx.log, bus });
  await sessions.load();
  const { backend, lives } = fakeBackend();
  const startBackend = backend.start;
  const start = vi.spyOn(backend, 'start');
  sessions.registerBackend(backend);
  const unsupported = () => Promise.reject(new Error('No worktree expected'));
  const { service } = registerHub(
    router,
    { ...ctx, sessions },
    {
      worktrees: {
        createForSession: unsupported,
        remove: unsupported,
        previewBranch: unsupported,
        tag: unsupported,
        branchOf: async () => 'main',
        hasRepository: async () => true,
        mainPathOf: async () => dataDir,
      },
      firstTurnMs: opts.firstTurnMs ?? 300,
      launchMs: 5_000,
      stallMs: opts.stallMs ?? 10 * 60_000,
    },
  );
  cleanups.push(
    () => service.dispose(),
    () => sessions.stopAll(),
  );
  const parent = await sessions.create({
    repoId: 'repo',
    cwd: dataDir,
    provider: 'codex',
    autoDelegate: true,
  });
  await sessions.waitFor(parent.id, ['idle']);
  const spawn = () =>
    service.callTool(parent.id, 'spawn_session', {
      provider: 'codex',
      title: 'Child',
      task: 'Do the thing.',
      worktree: 'parent',
    });
  /** Reports the hub recorded in the parent's chat. */
  const notices = () =>
    sessions.items(parent.id).flatMap((i) => (i.kind === 'hub' && i.direction === 'report' ? [i.text] : []));
  /** What each started CLI does with a hub message: a backend that never answers by default. */
  const silent = async (o: Parameters<typeof startBackend>[0], sink: Parameters<typeof startBackend>[1]) => {
    const live = await startBackend(o, sink);
    live.deliverHubMessage = () => {
      // Like a real turn: working from the moment the prompt goes in, then nothing.
      sink.state('running');
      return new Promise<void>(() => {});
    };
    return live;
  };
  const answering = async (
    o: Parameters<typeof startBackend>[0],
    sink: Parameters<typeof startBackend>[1],
  ) => {
    const live = await startBackend(o, sink);
    live.deliverHubMessage = reply(sink);
    return live;
  };
  return { sessions, service, bus, parent, lives, start, spawn, notices, silent, answering, startBackend };
}

const tasks = (sessions: LiveSessionRegistry, id: string) =>
  sessions.items(id).filter((i) => i.kind === 'hub' && i.direction === 'task');

describe('hub: a spawned child must start its first turn', () => {
  it('confirms the first turn: started, no relaunch', async () => {
    const r = await setup();
    r.start.mockImplementationOnce(r.answering);
    const res = await r.spawn();
    expect(res).toMatchObject({ status: 'started', started: true });
    expect(res.reason).toBeUndefined();
    // The parent's CLI and the child's.
    expect(r.start).toHaveBeenCalledTimes(2);
    expect(tasks(r.sessions, res.session_id as string)).toHaveLength(1);
  });

  it('a silent backend is stopped and the same session relaunched once; no second TASK item', async () => {
    const r = await setup();
    r.start.mockImplementationOnce(r.silent).mockImplementationOnce(r.answering);
    const res = await r.spawn();
    expect(res).toMatchObject({ status: 'started', started: true });
    expect(r.start).toHaveBeenCalledTimes(3);
    expect((r.lives[1] as FakeLive).closes).toBe(1);
    expect(tasks(r.sessions, res.session_id as string)).toHaveLength(1);
    expect(r.sessions.get(res.session_id as string)?.state).toBe('running');
  });

  it('silent twice: failed to start, the parent is told once and wait returns at once', async () => {
    const r = await setup();
    r.start.mockImplementation(r.silent);
    const spawning = r.spawn();
    const childId = await eventually(() => r.sessions.list().find((s) => s.parentId === r.parent.id)?.id, {
      what: 'the child session',
    });
    const waiting = r.service.callTool(r.parent.id, 'wait', { session_id: childId, timeout_s: 30 });
    const res = await spawning;
    expect(res).toMatchObject({ status: 'started', session_id: childId, started: false });
    expect(res.reason).toContain('Child never started: no response from the agent within');
    expect(res.reason).toContain('Respawn, pick another provider, or check the CLI.');
    expect(r.start).toHaveBeenCalledTimes(3);

    const child = r.sessions.get(childId) as SessionSummary;
    expect(child.state).toBe('error');
    expect(child.statusLine).toContain('never started');
    expect(r.sessions.items(childId).some((i) => i.kind === 'system' && i.code === 'start-failed')).toBe(
      true,
    );
    expect((await r.service.callTool(r.parent.id, 'list_sessions', {})).sessions).toContainEqual(
      expect.objectContaining({
        session_id: childId,
        state: 'error',
        status: expect.stringContaining('never started'),
      }),
    );

    // Not held until the 30 s timeout: the wait ends with the report.
    const w = (await waiting) as WaitSessionResult;
    expect(w).toMatchObject({ session_id: childId, state: 'error', finished: true, timed_out: false });
    expect(w.reports.join('\n')).toContain('Child never started');
    expect(r.notices().filter((t) => t.includes('never started'))).toHaveLength(1);
  });

  it('a process that exits at once: the reason carries its exit code', async () => {
    const r = await setup();
    r.start.mockImplementation(async (o, sink) => {
      const live = await r.startBackend(o, sink);
      live.deliverHubMessage = async () => {
        sink.exited(7, 'boom');
      };
      return live;
    });
    const res = await r.spawn();
    expect(res).toMatchObject({ status: 'started', started: false });
    expect(res.reason).toContain('process exited (code 7)');
    expect(r.sessions.get(res.session_id as string)?.state).toBe('error');
  });

  it('pauses a first turn that hits a usage limit and starts its task at reset', async () => {
    const r = await setup();
    const reset = new Date(Date.now() - 1000).toISOString();
    r.start.mockImplementation(async (o, sink) => {
      const live = await r.startBackend(o, sink);
      live.deliverHubMessage = async () => {
        sink.state('running');
        sink.item('append', {
          kind: 'system',
          id: 'limit',
          at: new Date().toISOString(),
          level: 'error',
          code: 'limit',
          text: `You've reached your 5-hour usage limit. Try again at ${reset}`,
        });
        sink.state('idle');
      };
      return live;
    });
    const res = await r.spawn();
    const childId = res.session_id as string;
    expect(res).toMatchObject({ status: 'started', started: false });
    expect(res.reason).not.toContain('never started');
    expect(r.sessions.get(childId)).toMatchObject({
      state: 'paused',
      usagePause: { windowId: 'session', resetsAt: reset },
    });
    expect(r.start).toHaveBeenCalledTimes(2);

    r.start.mockImplementation(r.answering);
    const at = new Date(Date.now() + 1000).toISOString();
    r.bus.emit('usage.updated', {
      provider: 'codex',
      backend: 'codex-acp',
      source: 'cli-command',
      available: true,
      login: { status: 'signed-in', method: null },
      windows: [{ id: 'session', label: '5-hour', usedPct: 0 }],
      updatedAt: at,
      windowsUpdatedAt: at,
    });
    await eventually(() => r.sessions.get(childId)?.state === 'running', {
      what: 'the first task to start after its limit reset',
    });
    expect(tasks(r.sessions, childId)).toHaveLength(1);
    expect(r.start).toHaveBeenCalledTimes(3);
  });

  it('a child stopped by the user while it is checked is left alone', async () => {
    const r = await setup({ firstTurnMs: 2_000 });
    r.start.mockImplementation(r.silent);
    const spawning = r.spawn();
    const childId = await eventually(() => r.sessions.list().find((s) => s.parentId === r.parent.id)?.id, {
      what: 'the child session',
    });
    await r.sessions.cancel(childId);
    const res = await spawning;
    expect(res).toMatchObject({ status: 'started', started: false });
    expect(res.reason).toContain('stopped or closed');
    expect(r.start).toHaveBeenCalledTimes(2);
    expect(r.sessions.get(childId)?.state).not.toBe('error');
    expect(r.notices()).toEqual([]);
  });

  it('a child that started and went silent is flagged to its parent once, and is not killed', async () => {
    const r = await setup({ stallMs: 300 });
    r.start.mockImplementationOnce(r.answering);
    const res = await r.spawn();
    const childId = res.session_id as string;
    await eventually(() => r.notices().find((t) => t.includes('stalled')), {
      timeoutMs: 4_000,
      what: 'the stall notice',
    });
    await new Promise((done) => setTimeout(done, 700));
    expect(r.notices().filter((t) => t.includes('stalled'))).toHaveLength(1);
    expect(r.sessions.get(childId)?.state).toBe('running');
    expect((r.lives[1] as FakeLive).closes).toBe(0);
  });
});

describe('startFailure', () => {
  const child = (over: Partial<SessionSummary> = {}) =>
    ({ id: 'c', provider: 'codex', state: 'running', ...over }) as SessionSummary;
  const system = (code: string, text: string, level: 'warn' | 'error' = 'error') =>
    ({ kind: 'system', id: code, at: '', level, text, code }) as const;

  it('says nothing while the child may still start', () => {
    expect(startFailure(child(), [], undefined)).toBeUndefined();
    expect(startFailure(child({ state: 'idle' }), [], undefined)).toBeUndefined();
  });

  it.each([
    [
      'an exit code',
      child({ state: 'error', statusLine: 'stopped · exit 3' }),
      [],
      'process exited (code 3)',
    ],
    [
      'a crash card',
      child({ state: 'error' }),
      [system('crashed', 'Codex stopped unexpectedly (exit 137).')],
      'process exited (code 137)',
    ],
    ['an expired login', child({ state: 'login-needed' }), [], 'login needed'],
    ['a usage limit', child({ state: 'paused' }), [], 'usage limit reached'],
    [
      'a missing CLI',
      child({ state: 'error' }),
      [system('not-installed', 'agent CLI not found')],
      'CLI not installed',
    ],
    [
      'the delivery reason',
      child({ state: 'error' }),
      [],
      'Could not resume session: adapter initialization failed',
    ],
  ])('names %s', (_what, c, fresh, reason) => {
    const delivery = reason.startsWith('Could not')
      ? { delivered: false, started: false, state: c.state, reason }
      : undefined;
    expect(startFailure(c, fresh, delivery)).toBe(reason);
  });
});
