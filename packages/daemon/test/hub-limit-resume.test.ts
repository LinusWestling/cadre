import type { ProviderUsage, SessionSummary } from '@aieditor/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerHub } from '../src/modules/hub/index.ts';
import { limitCleared, RESET_GRACE_MS, undeliveredTask } from '../src/modules/hub/limitResumes.ts';
import { RecoveryGate } from '../src/modules/hub/recoveryGate.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { type FakeLive, fakeBackend } from './support/fakeBackend.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.useRealTimers();
});

async function setup() {
  const { ctx, router, bus, dataDir, settings } = await testContext();
  const sessions = new LiveSessionRegistry({ dataDir, settings, log: ctx.log, bus });
  await sessions.load();
  const { backend, lives } = fakeBackend();
  const probe = backend.probe;
  backend.probe = async () => {
    const info = await probe();
    return { ...info, capabilities: { ...info.capabilities, resume: true } };
  };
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
    },
  );
  cleanups.push(
    () => service.dispose(),
    () => sessions.stopAll(),
  );
  const parent = await sessions.create({ repoId: 'repo', cwd: dataDir, provider: 'codex' });
  await sessions.waitFor(parent.id, ['idle']);
  const child = await sessions.create({
    repoId: 'repo',
    cwd: dataDir,
    provider: 'codex',
    parentId: parent.id,
    origin: 'hub',
    title: 'Child',
  });
  await sessions.waitFor(child.id, ['idle']);
  const live = lives[1] as FakeLive;
  live.sink.externalId('saved-acp-id');

  const message = () =>
    service.callTool(parent.id, 'send_message', { session_id: child.id, text: 'Continue' });
  const wait = () => service.callTool(parent.id, 'wait', { session_id: child.id, timeout_s: 30 });
  const notices = () =>
    sessions.items(parent.id).flatMap((i) => (i.kind === 'hub' && i.direction === 'report' ? [i.text] : []));
  function pause(resetsAt: string) {
    live.sink.state('running');
    live.sink.item('append', {
      kind: 'agent',
      id: 'notice',
      at: new Date().toISOString(),
      text: `You've reached your 5-hour usage limit. Try again at ${resetsAt}`,
    });
    live.sink.exited(null, 'Internal error');
  }
  function usage(opts: Partial<ProviderUsage> = {}) {
    const at = new Date().toISOString();
    bus.emit('usage.updated', {
      provider: 'codex',
      backend: 'codex-acp',
      source: 'cli-command',
      available: true,
      login: { status: 'signed-in', method: null },
      windows: [{ id: 'session', label: '5-hour', usedPct: 0 }],
      updatedAt: at,
      windowsUpdatedAt: at,
      ...opts,
    });
  }
  return {
    sessions,
    service,
    settings,
    bus,
    parent,
    child,
    live,
    start,
    startBackend,
    message,
    wait,
    notices,
    pause,
    usage,
  };
}

describe('hub task recovery', () => {
  it('resumes a crashed child by external id and waits for backend confirmation', async () => {
    const r = await setup();
    r.live.sink.exited(1);
    let confirm!: () => void;
    r.start.mockImplementationOnce(async (opts, sink) => {
      const live = await r.startBackend(opts, sink);
      live.deliverHubMessage = () =>
        new Promise<void>((resolve) => {
          confirm = () => {
            sink.state('running');
            resolve();
          };
        });
      return live;
    });
    let completed = false;
    const sending = r.message().then((result) => {
      completed = true;
      return result;
    });
    await eventually(() => confirm);
    expect(completed).toBe(false);
    expect(r.start.mock.calls.at(-1)?.[0].resumeExternalId).toBe('saved-acp-id');
    confirm();
    expect(await sending).toMatchObject({ delivered: true, started: true, state: 'running' });
  });

  it('reports the reason a crashed child could not relaunch', async () => {
    const r = await setup();
    r.live.sink.exited(1);
    r.start.mockRejectedValueOnce(new Error('adapter initialization failed'));
    expect(await r.message()).toMatchObject({
      delivered: false,
      started: false,
      state: 'error',
      reason: expect.stringContaining('adapter initialization failed'),
    });
  });

  it('times out a prompt that never receives backend confirmation', async () => {
    const r = await setup();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    r.live.deliverHubMessage = () => new Promise<void>(() => {});
    const sending = r.message();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await sending).toMatchObject({
      delivered: false,
      started: false,
      reason: expect.stringContaining('20 seconds'),
    });
    vi.useRealTimers();
  });

  it('does not report a false failure when a cold CLI resume takes over 20 seconds', async () => {
    const r = await setup();
    r.live.sink.exited(1);
    let confirm!: () => void;
    r.start.mockImplementationOnce(async (opts, sink) => {
      const live = await r.startBackend(opts, sink);
      live.deliverHubMessage = () =>
        new Promise<void>((resolve) => {
          confirm = () => {
            sink.state('running');
            resolve();
          };
        });
      return live;
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sending = r.message();
    for (let i = 0; i < 20 && !confirm; i++) await vi.advanceTimersByTimeAsync(0);
    expect(confirm).toBeDefined();
    await vi.advanceTimersByTimeAsync(20_000);
    confirm();
    expect(await sending).toMatchObject({ delivered: true, started: true, state: 'running' });
  });

  it('returns a pause to wait and list_sessions and notifies the parent only once', async () => {
    const r = await setup();
    const waiting = r.wait();
    const reset = new Date(Date.now() + 60_000).toISOString();
    r.pause(reset);
    r.live.sink.state('idle');
    expect(await waiting).toMatchObject({
      state: 'paused',
      finished: false,
      timed_out: false,
      resets_at: reset,
    });
    expect((await r.service.callTool(r.parent.id, 'list_sessions', {})).sessions).toContainEqual(
      expect.objectContaining({
        session_id: r.child.id,
        state: 'paused',
        status: expect.stringContaining(reset),
      }),
    );
    expect(r.notices()).toEqual([expect.stringContaining(reset)]);
    expect(await r.message()).toMatchObject({
      delivered: false,
      started: false,
      reason: expect.stringContaining(reset),
    });
    expect(r.start).toHaveBeenCalledTimes(2);
  });

  it('waits for a fresh quota reading and resumes the same task once', async () => {
    const r = await setup();
    const reset = new Date(Date.now() - 10_000).toISOString();
    r.pause(reset);
    const before = new Date(Date.now() - 20_000).toISOString();
    r.usage({ windows: [], windowsUpdatedAt: before }); // Local expiry alone.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await vi.advanceTimersByTimeAsync(1500);
    expect(r.start).toHaveBeenCalledTimes(2);
    vi.useRealTimers();

    let confirm!: () => void;
    r.start.mockImplementationOnce(async (opts, sink) => {
      const live = await r.startBackend(opts, sink);
      live.deliverHubMessage = (text: string) =>
        new Promise<void>((resolve) => {
          expect(text).toContain("Your provider's usage limit has reset. Continue where you stopped");
          confirm = () => {
            sink.state('running');
            resolve();
          };
        });
      return live;
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    r.usage();
    r.usage();
    await eventually(() => confirm);
    const waiting = r.wait();
    confirm();
    expect(await waiting).toMatchObject({ state: 'running', resumed: true, finished: false });
    expect(r.notices()).toEqual([expect.stringContaining('paused'), expect.stringContaining('resumed')]);
    expect(r.start).toHaveBeenCalledTimes(3);
  });

  it.each(['settings', 'session override'] as const)(
    'resumes a usage-paused child when %s frees a provider slot',
    async (source) => {
      const r = await setup();
      r.pause(new Date(Date.now() - 10_000).toISOString());
      await r.settings.patch({ providerConcurrency: { codex: 1 } });

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      r.usage({ windowsUpdatedAt: new Date(Date.now() + 1).toISOString() });
      await vi.advanceTimersByTimeAsync(1500);
      expect(r.sessions.get(r.child.id)?.state).toBe('paused');
      expect(r.start).toHaveBeenCalledTimes(2);
      vi.useRealTimers();

      if (source === 'settings') {
        const settings = await r.settings.patch({ providerConcurrency: { codex: 2 } });
        r.bus.emit('settings.changed', settings);
      } else {
        const request = await r.service.callTool(r.parent.id, 'request_limit_raise', {
          limit: 'provider:codex',
          reason: 'Resume the paused child',
        });
        expect(r.service.respondToLimit(request.request_id, 2, 'desktop')).toEqual({
          applied: true,
          value: 2,
        });
      }
      await eventually(() => r.notices().find((text) => text.includes('resumed after')));
      expect(r.start).toHaveBeenCalledTimes(3);
    },
  );

  it('resumes on the clock when no usage reading can come (every Claude session paused)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const r = await setup();
    r.pause(new Date(Date.now() + 60_000).toISOString());
    await vi.advanceTimersByTimeAsync(10);
    expect(r.sessions.get(r.child.id)?.state).toBe('paused');
    // The reset passes: the old reading expires and nothing new arrives.
    await vi.advanceTimersByTimeAsync(60_000 + RESET_GRACE_MS - 5_000);
    r.usage({
      available: false,
      windows: [],
      windowsUpdatedAt: new Date(Date.now() - 600_000).toISOString(),
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(r.start).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(r.start).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it('the clock never overrules a reading that still shows the limit, or a reset time already past', () => {
    const at = new Date(1_000_000).toISOString();
    const child = (resetsAt?: string) =>
      ({ usagePause: { at, windowId: 'session', ...(resetsAt ? { resetsAt } : {}) } }) as SessionSummary;
    const reset = new Date(1_000_000 + 60_000).toISOString();
    const late = 1_000_000 + 60_000 + RESET_GRACE_MS;
    const usage = (over: Partial<ProviderUsage>) =>
      ({ available: true, windows: [], updatedAt: at, ...over }) as ProviderUsage;
    expect(limitCleared(child(reset), undefined, late - 1)).toBe(false);
    expect(limitCleared(child(reset), undefined, late)).toBe(true);
    expect(limitCleared(child(reset), usage({ available: false }), late)).toBe(true);
    const full = usage({ windows: [{ id: 'weekly', label: '7-day', usedPct: 100 }] });
    expect(limitCleared(child(reset), full, late)).toBe(false);
    expect(limitCleared(child(reset), usage({ limitHit: { windowId: 'session' } }), late)).toBe(false);
    // No reset time, or one that was already past when the pause began: only a reading clears it.
    expect(limitCleared(child(), undefined, late * 2)).toBe(false);
    expect(limitCleared(child(new Date(500_000).toISOString()), undefined, late * 2)).toBe(false);
  });

  it.each(['archive', 'cancel'] as const)('does not resume a paused child after %s', async (action) => {
    const r = await setup();
    const reset = new Date(Date.now() - 60_000).toISOString();
    r.pause(reset);
    if (action === 'archive') await r.sessions.archive(r.child.id, true);
    else await r.sessions.cancel(r.child.id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    r.usage();
    await vi.advanceTimersByTimeAsync(1500);
    expect(r.start).toHaveBeenCalledTimes(2);
    expect(r.notices()).toHaveLength(1);
    vi.useRealTimers();
  });

  it('pauses on an account event during a turn and notifies the parent if auto-resume fails', async () => {
    const r = await setup();
    r.live.sink.state('running');
    r.usage({ limitHit: { windowId: 'session' } });
    r.live.sink.state('idle');
    expect(r.sessions.get(r.child.id)?.state).toBe('paused');
    r.start.mockRejectedValueOnce(new Error('session load failed'));
    await new Promise((resolve) => setTimeout(resolve, 5));
    r.usage();
    await eventually(() => r.notices().length === 2);
    expect(r.notices()[1]).toContain('session load failed');
  });

  it('hands an unstarted first task over again at reset instead of a bare "continue"', async () => {
    const r = await setup();
    // The task is in the app transcript, but the limit arrived before the CLI worked on it.
    await r.sessions.deliverHubMessage({
      fromSessionId: r.parent.id,
      toSessionId: r.child.id,
      direction: 'task',
      text: 'Draw the tide legend',
      deliver: false,
    });
    r.live.sink.state('running');
    r.live.sink.item('append', {
      kind: 'system',
      id: 'limit',
      at: new Date().toISOString(),
      level: 'error',
      code: 'limit',
      text: `You've reached your 5-hour usage limit. Try again at ${new Date(Date.now() - 10_000).toISOString()}`,
    });
    r.live.sink.exited(null, 'Internal error');
    expect(r.sessions.get(r.child.id)?.state).toBe('paused');

    const received: string[] = [];
    r.start.mockImplementationOnce(async (opts, sink) => {
      const live = await r.startBackend(opts, sink);
      live.deliverHubMessage = async (text: string) => {
        received.push(text);
        sink.state('running');
      };
      return live;
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    r.usage();
    await eventually(() => received.length > 0, { what: 'the recovered prompt', timeoutMs: 5000 });
    expect(received[0]).toContain('Draw the tide legend');
    expect(received[0]).not.toContain('Continue where you stopped');
    expect(received[0]).toContain('here is your task again');
    const tasks = r.sessions
      .items(r.child.id)
      .filter((item) => item.kind === 'hub' && item.direction === 'task');
    expect(tasks).toHaveLength(1);
  });
});

describe('undeliveredTask', () => {
  const at = new Date().toISOString();
  const task = {
    kind: 'hub' as const,
    id: 't',
    at,
    direction: 'task' as const,
    fromSessionId: 'parent',
    toSessionId: 'child',
    text: 'Do the thing',
    untrusted: true as const,
  };
  it('returns the task only while the agent has shown no work on it', () => {
    expect(undeliveredTask('child', [])).toBeUndefined();
    expect(undeliveredTask('child', [task])).toBe('Do the thing');
    expect(
      undeliveredTask('child', [task, { kind: 'system', id: 's', at, level: 'error', text: 'limit' }]),
    ).toBe('Do the thing');
    expect(undeliveredTask('child', [task, { kind: 'agent', id: 'a', at, text: 'On it' }])).toBeUndefined();
    expect(undeliveredTask('other', [task])).toBeUndefined();
  });
});

describe('RecoveryGate', () => {
  it('is busy for the length of one dispatch and tells the others when it is free', async () => {
    const gate = new RecoveryGate();
    let released = 0;
    gate.onRelease(() => released++);
    let finish!: () => void;
    const running = gate.run(() => new Promise<void>((resolve) => (finish = resolve)));
    expect(gate.busy).toBe(true);
    expect(released).toBe(0);
    finish();
    await running;
    expect(gate.busy).toBe(false);
    expect(released).toBe(1);
    await expect(gate.run(() => Promise.reject(new Error('failed')))).rejects.toThrow('failed');
    expect(gate.busy).toBe(false);
  });
});
