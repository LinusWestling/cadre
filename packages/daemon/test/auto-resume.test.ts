import type { ProviderUsage } from '@aieditor/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerHub } from '../src/modules/hub/index.ts';
import { AUTO_RESUME_DELAY_MS, AUTO_RESUME_PROMPT } from '../src/modules/sessions/autoResume.ts';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { registerSettings } from '../src/modules/settings/index.ts';
import { testContext } from './support/context.ts';
import { type FakeLive, fakeBackend } from './support/fakeBackend.ts';

const NOW = Date.parse('2026-12-12T10:00:00Z');
const RESET_MS = 60 * 60 * 1000;
const RESET = new Date(NOW + RESET_MS).toISOString();
const RESUME_AT = new Date(NOW + RESET_MS + AUTO_RESUME_DELAY_MS).toISOString();
const cleanups: (() => Promise<void>)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(async () => {
  for (const stop of cleanups.splice(0)) await stop();
  vi.useRealTimers();
});

async function setup(dataDir?: string, resumable = false) {
  const t = await testContext(dataDir ? { dataDir } : {});
  const sessions = new LiveSessionRegistry({
    dataDir: t.dataDir,
    settings: t.settings,
    log: t.ctx.log,
    bus: t.bus,
  });
  await sessions.load();
  const { backend, lives, hold, starts } = fakeBackend();
  if (resumable) {
    const probe = backend.probe;
    backend.probe = async () => {
      const info = await probe();
      return { ...info, capabilities: { ...info.capabilities, resume: true } };
    };
  }
  sessions.registerBackend(backend);
  const ctx = { ...t.ctx, sessions };
  registerSessions(t.router, ctx, { newWorktree: async () => t.dataDir });
  registerSettings(t.router, ctx);
  const unsupported = () => Promise.reject(new Error('No worktree expected'));
  registerHub(t.router, ctx, {
    worktrees: {
      createForSession: unsupported,
      remove: unsupported,
      previewBranch: unsupported,
      tag: unsupported,
      branchOf: async () => 'main',
      hasRepository: async () => true,
      mainPathOf: async () => t.dataDir,
    },
  });
  for (const start of ctx.onStart.splice(0)) await start({ port: 1234, url: 'http://127.0.0.1:1234' });

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await sessions.stopAll();
    for (const hook of ctx.onStop.splice(0)) await hook();
  };
  cleanups.push(stop);

  async function create(parentId?: string) {
    const s = await sessions.create({
      repoId: 'repo',
      cwd: t.dataDir,
      provider: 'codex',
      ...(parentId ? { parentId, origin: 'hub' } : {}),
    });
    await sessions.waitFor(s.id, ['idle']);
    return { id: s.id, live: lives.at(-1)! };
  }

  function usage(opts: Partial<ProviderUsage> = {}) {
    const at = new Date().toISOString();
    t.bus.emit('usage.updated', {
      provider: 'codex',
      backend: 'codex-acp',
      source: 'cli-command',
      available: true,
      login: { status: 'signed-in', method: 'subscription' },
      windows: [{ id: 'session', label: '5-hour', usedPct: 0 }],
      updatedAt: at,
      windowsUpdatedAt: at,
      ...opts,
    });
  }

  return { ...t, sessions, lives, starts, hold, create, stop, usage };
}

function pause(live: FakeLive, resetsAt?: string) {
  live.sink.state('running');
  live.sink.usage({ limitHit: { windowId: 'session', resetsAt } });
  live.sink.state('error', 'limit reached');
}

describe('automatic parent resume after a usage limit', () => {
  it('keeps a full provider paused until the timed resume can claim a slot', async () => {
    const t = await setup();
    await t.settings.patch({ providerConcurrency: { codex: 1 } });
    const { id, live } = await t.create();
    pause(live, RESET);
    const other = await t.create();
    await expect(t.sessions.prompt(id, 'continue', 'desktop')).rejects.toThrow(/session cap/);
    await vi.advanceTimersByTimeAsync(RESET_MS + AUTO_RESUME_DELAY_MS + 30_000);
    expect(live.prompts).toEqual([]);
    expect(t.sessions.get(id)).toMatchObject({ state: 'paused', autoResumeAt: RESUME_AT });
    expect(t.sessions.items(id).filter((i) => i.kind === 'user')).toEqual([]);

    await t.sessions.close(other.id);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(live.prompts.map((p) => p.text)).toEqual([AUTO_RESUME_PROMPT]);
    expect(t.sessions.get(id)?.autoResumeAt).toBeUndefined();
  });

  it('allows just one of two simultaneous automatic resumes into a single slot', async () => {
    const t = await setup();
    await t.settings.patch({ providerConcurrency: { codex: 1 } });
    const first = await t.create();
    pause(first.live, RESET);
    const second = await t.create();
    pause(second.live, RESET);
    await vi.advanceTimersByTimeAsync(RESET_MS + AUTO_RESUME_DELAY_MS + 1);
    expect(t.lives.flatMap((live) => live.prompts)).toHaveLength(1);
    expect(t.sessions.list().filter((s) => s.state === 'paused')).toHaveLength(1);
  });

  it('keeps an unsent message intact when another session took the paused slot', async () => {
    const t = await setup();
    await t.settings.patch({ providerConcurrency: { codex: 1 } });
    const { id, live } = await t.create();
    live.reply = async () => {
      throw Object.assign(new Error('stopped'), { cancelled: true });
    };
    await t.sessions.prompt(id, 'look', 'desktop');
    const item = t.sessions.items(id).find((i) => i.kind === 'user')!;
    pause(live, RESET);
    const other = await t.create();
    live.reply = undefined;
    await expect(t.sessions.unsent(id, item.id, 'send')).rejects.toThrow(/session cap/);
    expect(t.sessions.items(id).find((i) => i.id === item.id)).toMatchObject({ delivery: 'not-sent' });
    expect(live.prompts).toHaveLength(1);
    await t.sessions.close(other.id);
    await t.sessions.unsent(id, item.id, 'send');
    expect(live.prompts).toHaveLength(2);
  });

  it('resumes once at reset + 2 minutes and re-arms for the next limit', async () => {
    const t = await setup();
    const { id, live } = await t.create();
    pause(live, RESET);
    expect(t.sessions.get(id)).toMatchObject({
      state: 'paused',
      usagePause: { windowId: 'session', resetsAt: RESET },
      autoResumeAt: RESUME_AT,
    });

    await vi.advanceTimersByTimeAsync(RESET_MS + AUTO_RESUME_DELAY_MS - 1);
    expect(live.prompts).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(live.prompts.map((p) => p.text)).toEqual([AUTO_RESUME_PROMPT]);
    expect(t.sessions.get(id)?.autoResumeAt).toBeUndefined();

    await vi.advanceTimersByTimeAsync(RESET_MS);
    expect(live.prompts).toHaveLength(1);

    pause(live, new Date(Date.now() + RESET_MS).toISOString());
    await vi.advanceTimersByTimeAsync(RESET_MS + AUTO_RESUME_DELAY_MS);
    expect(live.prompts.map((p) => p.text)).toEqual([AUTO_RESUME_PROMPT, AUTO_RESUME_PROMPT]);
  });

  it('starts the CLI again for the resume: the one that reported the limit sits in its limit dialog', async () => {
    const t = await setup(undefined, true);
    const { id, live } = await t.create();
    live.sink.externalId('conversation-1');
    live.sink.state('running');
    // The CLI says so itself, as Claude does when a turn stops on the limit.
    live.sink.item('append', {
      kind: 'system',
      id: 'limit-1',
      at: new Date().toISOString(),
      level: 'error',
      text: "You've hit your 5-hour limit · resets 11am (UTC)",
    });
    live.sink.state('error', 'stopped with an error');
    expect(t.sessions.get(id)?.state).toBe('paused');

    await vi.advanceTimersByTimeAsync(RESET_MS + AUTO_RESUME_DELAY_MS);
    await vi.advanceTimersByTimeAsync(10);
    // Not typed into the old CLI (its dialog would swallow it): closed, started again, same conversation.
    expect(live.prompts).toEqual([]);
    expect(live.closes).toBe(1);
    expect(t.lives).toHaveLength(2);
    expect(t.starts.at(-1)?.resumeExternalId).toBe('conversation-1');
    expect(t.lives[1]?.prompts.map((p) => p.text)).toEqual([AUTO_RESUME_PROMPT]);
  });

  it('retains the stale CLI until a retry has room to replace it', async () => {
    const t = await setup(undefined, true);
    await t.settings.patch({ providerConcurrency: { codex: 1 } });
    const { id, live } = await t.create();
    live.sink.externalId('conversation-1');
    live.sink.state('running');
    live.sink.item('append', {
      kind: 'system',
      id: 'limit',
      at: new Date().toISOString(),
      level: 'error',
      text: "You've hit your 5-hour limit · resets 11am (UTC)",
    });
    live.sink.state('error', 'limit reached');
    const other = await t.create();
    await expect(t.sessions.retry(id)).rejects.toThrow(/session cap/);
    expect(live.closes).toBe(0);
    expect(t.sessions.get(id)).toMatchObject({ state: 'paused', autoResumeAt: RESUME_AT });
    await t.sessions.close(other.id);
    await t.sessions.retry(id);
    expect(live.closes).toBe(1);
    expect(t.starts.at(-1)?.resumeExternalId).toBe('conversation-1');
  });

  it('the Resume button after a limit starts the CLI again too, and sends what was waiting', async () => {
    const t = await setup(undefined, true);
    const { id, live } = await t.create();
    live.sink.externalId('conversation-1');
    live.sink.state('running');
    live.sink.item('append', {
      kind: 'system',
      id: 'limit-4',
      at: new Date().toISOString(),
      level: 'error',
      text: "You've hit your 5-hour limit · resets 11am (UTC)",
    });
    live.sink.state('error', 'stopped with an error');
    expect(t.sessions.get(id)?.state).toBe('paused');

    const resumed = t.sessions.retry(id);
    await vi.advanceTimersByTimeAsync(50);
    await resumed;
    expect(live.closes).toBe(1);
    expect(t.lives).toHaveLength(2);
    expect(t.starts.at(-1)?.resumeExternalId).toBe('conversation-1');
    expect(t.sessions.get(id)?.usagePause).toBeUndefined();
  });

  it('a restart that is refused is reported: Resume fails, and an unsent message stays unsent', async () => {
    for (const action of ['resume', 'send'] as const) {
      const t = await setup(undefined, true);
      const { id, live } = await t.create();
      live.sink.externalId('conversation-1');
      live.sink.state('running');
      live.reply = () => Promise.reject(Object.assign(new Error('stopped'), { cancelled: true }));
      await t.sessions.prompt(id, 'look', 'desktop');
      await vi.advanceTimersByTimeAsync(10);
      const unsent = () => t.sessions.items(id).find((i) => i.kind === 'user');
      expect(unsent()).toMatchObject({ delivery: 'not-sent' });
      live.sink.item('append', {
        kind: 'system',
        id: 'limit-5',
        at: new Date().toISOString(),
        level: 'error',
        text: "You've hit your 5-hour limit · resets 11am (UTC)",
      });
      live.sink.state('error', 'stopped with an error');
      expect(t.sessions.get(id)?.state).toBe('paused');
      await t.settings.patch({ backends: { 'codex-acp': { enabled: false } } });

      const done =
        action === 'resume' ? t.sessions.retry(id) : t.sessions.unsent(id, unsent()?.id as string, 'send');
      await Promise.all([
        expect(done, action).rejects.toThrow(/disabled in Settings/),
        vi.advanceTimersByTimeAsync(50),
      ]);
      expect(unsent(), action).toMatchObject({ delivery: 'not-sent' });
      expect(t.lives).toHaveLength(1);
    }
  });

  it('a message sent while that restart runs stays behind the one that caused it', async () => {
    const t = await setup(undefined, true);
    const { id, live } = await t.create();
    live.sink.externalId('conversation-1');
    live.sink.state('running');
    live.sink.item('append', {
      kind: 'system',
      id: 'limit-3',
      at: new Date().toISOString(),
      level: 'error',
      text: "You've hit your 5-hour limit · resets 11am (UTC)",
    });
    live.sink.state('error', 'stopped with an error');
    const first = t.sessions.prompt(id, 'first', 'desktop');
    const second = t.sessions.prompt(id, 'second', 'desktop');
    await vi.advanceTimersByTimeAsync(50);
    await Promise.all([first, second]);
    await vi.advanceTimersByTimeAsync(50);
    const order = t.sessions.items(id).flatMap((i) => (i.kind === 'user' ? [i.text] : []));
    expect(order).toEqual(['first', 'second']);
    expect(live.prompts).toEqual([]);
    expect(t.lives).toHaveLength(2);
  });

  it('a limit that arrives after the turn ended (a background sub-agent hit it) still pauses a hub child', async () => {
    const t = await setup();
    const parent = await t.create();
    const child = await t.create(parent.id);
    child.live.sink.state('running');
    child.live.sink.state('idle');
    child.live.sink.item('append', {
      kind: 'system',
      id: 'limit-2',
      at: new Date().toISOString(),
      level: 'error',
      text: "You've hit your 5-hour limit · resets 11am (UTC)",
    });
    child.live.sink.state('error', 'stopped with an error');
    expect(t.sessions.get(child.id)).toMatchObject({
      state: 'paused',
      usagePause: { windowId: 'session' },
    });
    // The parent is not paused by its child's limit line.
    expect(t.sessions.get(parent.id)?.state).toBe('idle');
  });

  it('dispatches the timed resume only to the parent and the quota-confirmed resume only to the child', async () => {
    const t = await setup();
    const parent = await t.create();
    const child = await t.create(parent.id);
    const hubDelivery = vi.spyOn(t.sessions, 'deliverHubMessage');
    pause(parent.live, RESET);
    pause(child.live, RESET);
    expect(t.sessions.get(child.id)).toMatchObject({ state: 'paused', usagePause: { resetsAt: RESET } });
    expect(t.sessions.get(child.id)?.autoResumeAt).toBeUndefined();

    await vi.advanceTimersByTimeAsync(RESET_MS);
    expect(hubDelivery.mock.calls.filter(([msg]) => msg.resumeAfterLimit)).toEqual([]);
    t.usage();
    await vi.advanceTimersByTimeAsync(1_000);
    const resumes = hubDelivery.mock.calls.filter(([msg]) => msg.resumeAfterLimit);
    expect(resumes.map(([msg]) => msg.toSessionId)).toEqual([child.id]);
    expect(t.sessions.get(child.id)?.state).toBe('idle');
    expect(parent.live.prompts).toEqual([]);

    const resumedChild = t.lives.at(-1)!;
    pause(resumedChild, new Date(Date.now() + 1_000).toISOString());
    await vi.advanceTimersByTimeAsync(AUTO_RESUME_DELAY_MS + 1_000);
    expect(parent.live.prompts.map((p) => p.text)).toEqual([AUTO_RESUME_PROMPT]);
    expect(resumedChild.prompts).toEqual([]);
    expect(hubDelivery.mock.calls.filter(([msg]) => msg.resumeAfterLimit)).toHaveLength(1);
  });

  it('suppresses an automatic resume on the same limit after a manual prompt', async () => {
    const t = await setup();
    const { id, live } = await t.create();
    pause(live, RESET);
    expect(await t.call('session.prompt', { sessionId: id, text: 'I will continue' })).toMatchObject({
      ok: true,
    });
    pause(live, RESET);
    expect(t.sessions.get(id)?.autoResumeAt).toBeUndefined();
    await vi.advanceTimersByTimeAsync(RESET_MS + AUTO_RESUME_DELAY_MS);
    expect(live.prompts.map((p) => p.text)).toEqual(['I will continue']);
  });

  it('persists the deadline from a matching window and resumes on startup when overdue', async () => {
    const first = await setup();
    const { id, live } = await first.create();
    first.usage({ windows: [{ id: 'session', label: '5-hour', usedPct: 100, resetsAt: RESET }] });
    pause(live);
    expect(first.sessions.get(id)).toMatchObject({
      autoResumeAt: RESUME_AT,
      usagePause: { resetsAt: RESET },
    });
    await first.stop();
    await vi.advanceTimersByTimeAsync(RESET_MS + AUTO_RESUME_DELAY_MS + 1);

    const second = await setup(first.dataDir);
    expect(second.sessions.get(id)).toMatchObject({ state: 'paused', autoResumeAt: RESUME_AT });
    await vi.advanceTimersByTimeAsync(1);
    expect(second.lives[0]?.prompts.map((p) => p.text)).toEqual([AUTO_RESUME_PROMPT]);
  });

  it('saves a limit reported just before quit as a pause with its deadline, and resumes it after restart', async () => {
    const first = await setup();
    const { id, live } = await first.create();
    // The limit is reported, but the app quits before the turn ends.
    live.sink.state('running');
    live.sink.usage({ limitHit: { windowId: 'session', resetsAt: RESET } });
    await first.stop();
    expect(first.sessions.get(id)).toMatchObject({
      state: 'paused',
      autoResumeAt: RESUME_AT,
      usagePause: { resetsAt: RESET },
    });
    await vi.advanceTimersByTimeAsync(RESET_MS + AUTO_RESUME_DELAY_MS + 1);

    const second = await setup(first.dataDir);
    expect(second.sessions.get(id)).toMatchObject({ state: 'paused', autoResumeAt: RESUME_AT });
    await vi.advanceTimersByTimeAsync(1);
    expect(second.lives[0]?.prompts.map((p) => p.text)).toEqual([AUTO_RESUME_PROMPT]);
  });

  it.each(['retry', 'cancel', 'close', 'archive'] as const)('clears a schedule on %s', async (action) => {
    const t = await setup();
    const { id, live } = await t.create();
    pause(live, RESET);
    const response = await t.call(`session.${action}`, {
      sessionId: id,
      ...(action === 'archive' ? { archived: true } : {}),
    });
    expect(response).toMatchObject({ ok: true });
    expect(t.sessions.get(id)?.autoResumeAt).toBeUndefined();
    await vi.advanceTimersByTimeAsync(RESET_MS + AUTO_RESUME_DELAY_MS);
    expect(live.prompts).toEqual([]);
  });

  it('leaves a due schedule intact when the daemon is shutting down', async () => {
    const t = await setup();
    const { id, live } = await t.create();
    pause(live, RESET);
    const held = t.hold();
    await t.sessions.create({ repoId: 'repo', cwd: t.dataDir, provider: 'codex' });
    const stopping = t.stop();
    try {
      await vi.advanceTimersByTimeAsync(RESET_MS + AUTO_RESUME_DELAY_MS);
      expect(live.prompts).toEqual([]);
      expect(t.sessions.get(id)?.autoResumeAt).toBe(RESUME_AT);
    } finally {
      held.release();
      await stopping;
    }
  });

  it('disarms the timer while autoResumeParents is off and re-arms it when turned back on', async () => {
    const t = await setup();
    const { live } = await t.create();
    pause(live, RESET);
    const set = (autoResumeParents: boolean) => t.call('settings.set', { patch: { autoResumeParents } });
    expect(await set(false)).toMatchObject({ ok: true });
    await vi.advanceTimersByTimeAsync(RESET_MS + AUTO_RESUME_DELAY_MS);
    expect(live.prompts).toEqual([]);
    expect(await set(true)).toMatchObject({ ok: true });
    await vi.advanceTimersByTimeAsync(1);
    expect(live.prompts.map((p) => p.text)).toEqual([AUTO_RESUME_PROMPT]);
  });
});
