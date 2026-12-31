import type { ProviderUsage } from '@aieditor/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerHub } from '../src/modules/hub/index.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { testContext } from './support/context.ts';
import { fakeBackend } from './support/fakeBackend.ts';
import { tempDir } from './support/tmp.ts';

const cleanups: Array<() => Promise<void>> = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
});
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.restoreAllMocks();
});

// Only the recovery clock is virtual. Let the real store finish its async writes between ticks.
async function advanceUntil(
  ready: () => unknown,
  { what, timeoutMs = 5000 }: { what: string; timeoutMs?: number },
) {
  for (let elapsed = 0; !ready(); elapsed += 25) {
    if (elapsed >= timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await vi.advanceTimersByTimeAsync(25);
  }
}

function usage(limitHit?: ProviderUsage['limitHit']): ProviderUsage {
  const at = new Date(Date.now() + 1000).toISOString();
  return {
    provider: 'codex',
    backend: 'codex-acp',
    source: 'cli-command',
    available: true,
    login: { status: 'signed-in', method: null },
    windows: [{ id: 'session', label: '5-hour', usedPct: limitHit ? 100 : 0 }],
    updatedAt: at,
    windowsUpdatedAt: at,
    ...(limitHit ? { limitHit } : {}),
  };
}

async function boot(dataDir: string, account: ProviderUsage[] = [], restartRetryMs?: number[]) {
  const { ctx, router, bus, settings } = await testContext({ dataDir });
  const sessions = new LiveSessionRegistry({ dataDir, settings, log: ctx.log, bus });
  await sessions.load();
  const { backend, lives, hold } = fakeBackend();
  const probe = backend.probe;
  backend.probe = async () => {
    const info = await probe();
    return { ...info, capabilities: { ...info.capabilities, resume: true } };
  };
  const original = backend.start;
  const start = vi.spyOn(backend, 'start').mockImplementation(async (opts, sink) => {
    const live = await original(opts, sink);
    live.deliverHubMessage = async () => sink.state('running');
    return live;
  });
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
      usage: () => account,
      ...(restartRetryMs ? { restartRetryMs } : {}),
    },
  );
  const rig = { ctx, bus, sessions, service, lives, start, hold };
  cleanups.push(async () => {
    await service.dispose();
    await sessions.stopAll();
  });
  return rig;
}

async function daemonStarted(rig: Awaited<ReturnType<typeof boot>>) {
  for (const hook of rig.ctx.onStart.splice(0)) await hook({ port: 43123, url: 'http://127.0.0.1:43123' });
}

async function interruptedTree(dataDir: string) {
  const first = await boot(dataDir);
  const parent = await first.sessions.create({ repoId: 'repo', cwd: dataDir, provider: 'codex' });
  await first.sessions.waitFor(parent.id, ['idle']);
  const child = await first.sessions.create({
    repoId: 'repo',
    cwd: dataDir,
    provider: 'codex',
    parentId: parent.id,
    origin: 'hub',
    title: 'Child',
  });
  await first.sessions.waitFor(child.id, ['idle']);
  first.lives[0]?.sink.externalId('parent-external');
  first.lives[1]?.sink.externalId('child-external');
  return { first, parent, child };
}

const hubTexts = (sessions: LiveSessionRegistry, id: string) =>
  sessions.items(id).flatMap((item) => (item.kind === 'hub' ? [item.text] : []));

describe('hub recovery after an app restart', () => {
  it('continues standalone work once in the original conversation and leaves idle chats alone', async () => {
    const dataDir = await tempDir();
    const first = await boot(dataDir);
    const opts = { repoId: 'repo', cwd: dataDir, provider: 'codex' as const };
    const idle = await first.sessions.create(opts);
    await first.sessions.waitFor(idle.id, ['idle']);
    const working = await first.sessions.create(opts);
    await first.sessions.waitFor(working.id, ['idle']);
    first.lives[1]?.sink.externalId('original');
    first.lives[1]?.sink.state('running');
    await first.sessions.stopAll();
    await first.service.dispose();

    const second = await boot(dataDir);
    await daemonStarted(second);
    await advanceUntil(() => second.lives[0]?.prompts.length, {
      what: 'standalone continuation',
      timeoutMs: 3500,
    });
    expect(second.start).toHaveBeenCalledTimes(1);
    expect(second.start.mock.calls[0]?.[0]).toMatchObject({
      sessionId: working.id,
      resumeExternalId: 'original',
    });
    expect(second.lives[0]?.prompts).toEqual([
      expect.objectContaining({ text: expect.stringContaining('Continue where you stopped') }),
    ]);
    expect(second.sessions.get(working.id)?.interruptedAt).toBeUndefined();
    expect(second.sessions.get(idle.id)?.state).toBe('stopped');
  });

  it('retries a refused standalone launch without duplicating the continuation', async () => {
    const dataDir = await tempDir();
    const first = await boot(dataDir);
    const session = await first.sessions.create({ repoId: 'repo', cwd: dataDir, provider: 'codex' });
    await first.sessions.waitFor(session.id, ['idle']);
    first.lives[0]?.sink.externalId('original');
    first.lives[0]?.sink.state('running');
    await first.sessions.stopAll();
    await first.service.dispose();

    const second = await boot(dataDir, [], [50]);
    second.start.mockRejectedValueOnce(new Error('launch refused'));
    await daemonStarted(second);
    await advanceUntil(() => second.lives[0]?.prompts.length, { what: 'standalone retry' });
    expect(second.start).toHaveBeenCalledTimes(2);
    expect(second.lives[0]?.prompts).toHaveLength(1);
    expect(second.sessions.get(session.id)?.interruptedAt).toBeUndefined();
  });

  it('resumes an interrupted child and its orchestrating parent, and notices the parent', async () => {
    const dataDir = await tempDir();
    const { first, parent, child } = await interruptedTree(dataDir);
    first.lives[0]?.sink.state('running');
    first.lives[1]?.sink.state('running');
    await first.sessions.stopAll();
    await first.service.dispose();
    expect(first.sessions.get(child.id)?.interruptedAt).toEqual(expect.any(String));

    const second = await boot(dataDir);
    await daemonStarted(second);
    await advanceUntil(
      () =>
        hubTexts(second.sessions, child.id).some((text) =>
          text.includes('The app restarted and interrupted'),
        ),
      { what: 'the child restart prompt' },
    );
    await advanceUntil(
      () =>
        hubTexts(second.sessions, parent.id).some((text) => text.includes('resumed after the app restarted')),
      { what: 'the parent resume notice' },
    );
    expect(hubTexts(second.sessions, parent.id).join('\n')).toContain('Child');
    expect(hubTexts(second.sessions, parent.id).join('\n')).toContain('stopped');
    expect(second.sessions.get(child.id)).toMatchObject({ state: 'running', interruptedAt: undefined });
    expect(second.start.mock.calls.at(-1)?.[0].resumeExternalId).toBe('child-external');
  });

  it('resumes a stopped child with usagePause when a fresh reading shows room', async () => {
    const dataDir = await tempDir();
    const { first, child } = await interruptedTree(dataDir);
    first.lives[1]?.sink.state('running');
    first.bus.emit('usage.updated', usage({ windowId: 'session', message: 'limit reached' }));
    await first.sessions.stopAll();
    await first.service.dispose();
    expect(first.sessions.get(child.id)).toMatchObject({ state: 'stopped', usagePause: expect.any(Object) });

    const second = await boot(dataDir);
    await daemonStarted(second);
    second.bus.emit('usage.updated', usage());
    await advanceUntil(() => second.sessions.get(child.id)?.state === 'running', {
      what: 'the usage-paused child to resume',
    });
    expect(hubTexts(second.sessions, child.id).join('\n')).toContain('usage limit has reset');
    expect(second.sessions.get(child.id)?.usagePause).toBeUndefined();
  });

  it('converts an interrupted child to usagePause when its provider is still limited', async () => {
    const dataDir = await tempDir();
    const { first, child } = await interruptedTree(dataDir);
    first.lives[1]?.sink.state('running');
    await first.sessions.stopAll();
    await first.service.dispose();

    const reset = new Date(Date.now() + 60_000).toISOString();
    const second = await boot(dataDir, [
      usage({ windowId: 'session', resetsAt: reset, message: 'limit reached' }),
    ]);
    await daemonStarted(second);
    await advanceUntil(() => second.sessions.get(child.id)?.state === 'paused', {
      what: 'the limited child to pause',
    });
    expect(second.sessions.get(child.id)?.usagePause).toMatchObject({ windowId: 'session', resetsAt: reset });
    expect(second.start.mock.calls.some(([opts]) => opts.sessionId === child.id)).toBe(false);
  });

  it('clears the interruption marker on a user stop and leaves that child stopped on the next restart', async () => {
    const dataDir = await tempDir();
    const { first, child } = await interruptedTree(dataDir);
    first.lives[1]?.sink.state('running');
    await first.sessions.stopAll();
    await first.service.dispose();

    const second = await boot(dataDir);
    await daemonStarted(second);
    await advanceUntil(() => second.sessions.get(child.id)?.state === 'running', {
      what: 'the interrupted child to resume',
    });
    await second.sessions.cancel(child.id);
    expect(second.sessions.get(child.id)).toMatchObject({ statusLine: 'stopping', interruptedAt: undefined });
    await second.sessions.stopAll();
    await second.service.dispose();
    expect(second.sessions.get(child.id)?.interruptedAt).toBeUndefined();

    const third = await boot(dataDir);
    await daemonStarted(third);
    await vi.advanceTimersByTimeAsync(1200);
    expect(third.start.mock.calls.some(([opts]) => opts.sessionId === child.id)).toBe(false);
    expect(third.sessions.get(child.id)?.interruptedAt).toBeUndefined();
  });

  it('a user stop ends the quota recovery of a restored stopped child, across the next restart too', async () => {
    const dataDir = await tempDir();
    const { first, child } = await interruptedTree(dataDir);
    first.lives[1]?.sink.state('running');
    first.bus.emit('usage.updated', usage({ windowId: 'session', message: 'limit reached' }));
    await first.sessions.stopAll();
    await first.service.dispose();

    const second = await boot(dataDir);
    await daemonStarted(second);
    expect(second.sessions.get(child.id)).toMatchObject({ state: 'stopped', usagePause: expect.any(Object) });
    await second.sessions.cancel(child.id);
    expect(second.sessions.get(child.id)?.usagePause).toBeUndefined();
    await second.sessions.stopAll();
    await second.service.dispose();

    const third = await boot(dataDir);
    await daemonStarted(third);
    third.bus.emit('usage.updated', usage());
    await vi.advanceTimersByTimeAsync(1300);
    expect(third.start.mock.calls.some(([opts]) => opts.sessionId === child.id)).toBe(false);
    expect(third.sessions.get(child.id)?.state).toBe('stopped');
  });

  it('tries a recovery again after the backend rejected the start, and keeps the marker meanwhile', async () => {
    const dataDir = await tempDir();
    const { first, child } = await interruptedTree(dataDir);
    first.lives[1]?.sink.state('running');
    await first.sessions.stopAll();
    await first.service.dispose();

    const second = await boot(dataDir, [], [20]);
    second.start.mockImplementationOnce(async () => {
      throw new Error('launch refused');
    });
    await daemonStarted(second);
    await advanceUntil(() => second.sessions.get(child.id)?.state === 'error', { what: 'the failed start' });
    expect(second.sessions.get(child.id)?.interruptedAt).toEqual(expect.any(String));
    await advanceUntil(() => second.sessions.get(child.id)?.state === 'running', {
      what: 'the second recovery attempt',
      timeoutMs: 5000,
    });
    expect(second.sessions.get(child.id)?.interruptedAt).toBeUndefined();
    // Two attempts, one message in the chat.
    expect(
      hubTexts(second.sessions, child.id).filter((text) => text.includes('The app restarted')),
    ).toHaveLength(1);
  });

  it('records the resume notice without restarting a parent that is not being recovered', async () => {
    const dataDir = await tempDir();
    const { first, parent, child } = await interruptedTree(dataDir);
    // Only the child was working: the parent was idle (or stopped by the user) when the app closed.
    first.lives[1]?.sink.state('running');
    await first.sessions.stopAll();
    await first.service.dispose();
    expect(first.sessions.get(parent.id)?.interruptedAt).toBeUndefined();

    const second = await boot(dataDir);
    await daemonStarted(second);
    await advanceUntil(
      () =>
        hubTexts(second.sessions, parent.id).some((text) => text.includes('resumed after the app restarted')),
      { what: 'the recorded resume notice' },
    );
    await vi.advanceTimersByTimeAsync(200);
    expect(second.sessions.get(parent.id)?.state).toBe('stopped');
    expect(second.start.mock.calls.some(([opts]) => opts.sessionId === parent.id)).toBe(false);
    expect(second.sessions.get(child.id)?.state).toBe('running');
  });

  it('leaves a session the user is already starting alone: no recovery prompt on top of theirs', async () => {
    const dataDir = await tempDir();
    const { first, child } = await interruptedTree(dataDir);
    first.lives[1]?.sink.state('running');
    await first.sessions.stopAll();
    await first.service.dispose();

    const second = await boot(dataDir);
    const pending = second.hold();
    const prompting = second.sessions.prompt(child.id, 'my own message', 'desktop');
    try {
      await daemonStarted(second);
      await advanceUntil(() => second.start.mock.calls.length, { what: 'the user launch' });
      await vi.advanceTimersByTimeAsync(1500);
      expect(second.start).toHaveBeenCalledTimes(1);
    } finally {
      // Teardown waits for the held start, so a failed assertion must release it too.
      pending.release();
      await prompting;
    }
    await vi.advanceTimersByTimeAsync(1300);
    expect(hubTexts(second.sessions, child.id).some((text) => text.includes('The app restarted'))).toBe(
      false,
    );
    expect(second.start.mock.calls.filter(([opts]) => opts.sessionId === child.id)).toHaveLength(1);
  });

  it('a resume notice does not start a parent whose own recovery is waiting for its retry', async () => {
    const dataDir = await tempDir();
    const { first, parent, child } = await interruptedTree(dataDir);
    first.lives[0]?.sink.state('running');
    first.lives[1]?.sink.state('running');
    await first.sessions.stopAll();
    await first.service.dispose();

    const second = await boot(dataDir, [], [60_000]);
    const original = second.start.getMockImplementation();
    second.start.mockImplementation(async (opts, sink) => {
      if (opts.sessionId === parent.id) throw new Error('launch refused');
      return (original as NonNullable<typeof original>)(opts, sink);
    });
    await daemonStarted(second);
    await advanceUntil(() => second.sessions.get(child.id)?.state === 'running', {
      what: 'the child to resume',
      timeoutMs: 8000,
    });
    await advanceUntil(
      () =>
        hubTexts(second.sessions, parent.id).some((text) => text.includes('resumed after the app restarted')),
      { what: 'the recorded notice' },
    );
    await vi.advanceTimersByTimeAsync(300);
    expect(second.start.mock.calls.filter(([opts]) => opts.sessionId === parent.id)).toHaveLength(1);
  });
});
