import { getEventListeners } from 'node:events';
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ChatItem, ModelOption } from '@aieditor/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../src/core/events.ts';
import * as jsonFile from '../src/core/jsonFile.ts';
import { createLogger, type Logger } from '../src/core/log.ts';
import type { ErrorClass } from '../src/modules/agents/backend.ts';
import { BackendCatalog } from '../src/modules/sessions/backendCatalog.ts';
import { deleteArchived } from '../src/modules/sessions/deleteArchived.ts';
import * as images from '../src/modules/sessions/images.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { SettingsStore } from '../src/modules/settings/store.ts';
import { readAcpUsage } from '../src/modules/usage/index.ts';
import { eventually } from './support/eventually.ts';
import { type FakeLive, fakeBackend } from './support/fakeBackend.ts';
import { tempDir } from './support/tmp.ts';

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
const IMG = { mimeType: 'image/png' as const, data: PNG };

const quiet = createLogger('test', true);

async function rig(log: Logger = quiet) {
  const dataDir = await tempDir();
  const settings = new SettingsStore(dataDir);
  await settings.load();
  const reg = new LiveSessionRegistry({ dataDir, bus: new EventBus(), log, settings, env: () => ({}) });
  await reg.load();
  const fb = fakeBackend();
  reg.registerBackend(fb.backend);
  const create = (prompt?: string, over: { model?: string; effort?: string } = {}) =>
    reg.create({
      repoId: 'r',
      cwd: dataDir,
      provider: 'codex',
      backend: 'codex-acp',
      ...(prompt ? { prompt } : {}),
      ...over,
    });
  return { reg, fb, dataDir, create, settings };
}

const tick = () => new Promise((r) => setTimeout(r, 10));
const failure = (message: string, f: ErrorClass) => Object.assign(new Error(message), { failure: f });
const users = (items: ChatItem[]) => items.filter((i) => i.kind === 'user');

afterEach(() => {
  vi.restoreAllMocks();
});

describe('session lifecycle: starts racing shutdown, archive and close', () => {
  it('deduplicates concurrent and late retries before storing the same phone images twice', async () => {
    const { reg, create } = await rig();
    const s = await create();
    const retry = () => reg.prompt(s.id, 'fix', 'device', [IMG], false, 'a'.repeat(32));
    await Promise.all([retry(), retry()]);
    await retry();
    expect(users(reg.items(s.id))).toHaveLength(1);
    await reg.stopAll();
  });
  it('enforces provider slots across racing user starts and retries until an archive frees a slot', async () => {
    const { reg, create, settings } = await rig();
    await settings.patch({ providerConcurrency: { codex: 1 } });
    const [a, b] = await Promise.allSettled([create(), create()]);
    expect(a.status).toBe('fulfilled');
    expect(b).toMatchObject({
      status: 'rejected',
      reason: { code: 'conflict', message: expect.stringContaining('Codex session cap') },
    });
    if (a.status !== 'fulfilled') throw a.reason;
    await reg.archive(a.value.id, true);
    const next = await create();
    await expect(reg.retry(a.value.id)).rejects.toThrow(/Codex session cap/);
    await reg.archive(next.id, true);
    await expect(reg.retry(a.value.id)).resolves.toMatchObject({ id: a.value.id });
    await reg.stopAll();
  });

  it('removes only the new images if another session takes the slot during an upload', async () => {
    const { reg, create, settings, fb, dataDir } = await rig();
    await settings.patch({ providerConcurrency: { codex: 1 } });
    const first = await create();
    await reg.waitFor(first.id, ['idle']);
    await reg.prompt(first.id, 'keep', 'desktop', [IMG]);
    const dir = images.imagesDir(dataDir, first.id);
    const original = await readdir(dir);
    expect(original).toHaveLength(1);
    fb.lives[0]!.sink.state('paused');
    const save = images.saveImages;
    vi.spyOn(images, 'saveImages').mockImplementationOnce(async (...args) => {
      const result = await save(...args);
      await create();
      return result;
    });

    await expect(reg.prompt(first.id, 'blocked', 'desktop', [IMG, IMG])).rejects.toThrow(/session cap/);
    expect(await readdir(dir)).toEqual(original);
    expect(users(reg.items(first.id)).map((item) => item.text)).toEqual(['keep']);
    await reg.stopAll();
  });

  it('rechecks the provider cap before retrying a live CLI after rate retries ran out', async () => {
    const { reg, create, settings, fb } = await rig();
    await settings.patch({ providerConcurrency: { codex: 1 } });
    const first = await create();
    await reg.waitFor(first.id, ['idle']);
    const live = fb.lives[0]!;
    live.reply = async () => {
      throw failure('slow down', { code: 'rate-limited', retryAfterSec: 0 });
    };
    await reg.prompt(first.id, 'original', 'desktop');
    await reg.waitFor(first.id, ['error'], { timeoutMs: 2000 });
    const attempts = live.prompts.length;
    live.reply = undefined;
    const second = await create();
    await expect(reg.retry(first.id)).rejects.toThrow(/session cap/);
    await expect(reg.prompt(first.id, 'another', 'desktop')).rejects.toThrow(/session cap/);
    const deliver = vi.spyOn(live, 'deliverHubMessage');
    await expect(
      reg.deliverHubMessage({
        fromSessionId: second.id,
        toSessionId: first.id,
        direction: 'message',
        text: 'hello',
      }),
    ).resolves.toMatchObject({
      started: false,
      queued: true,
      reason: expect.stringContaining('session cap'),
    });
    expect(deliver).not.toHaveBeenCalled();
    expect(live.prompts).toHaveLength(attempts);
    await reg.close(second.id);
    await reg.retry(first.id);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(live.prompts).toHaveLength(attempts + 1);
    expect(live.prompts.at(-1)?.text).toBe('original');
    await expect(create()).rejects.toThrow(/session cap/);
    await reg.stopAll();
  });

  it('checks a failed hub child again when another session took the slot before relaunch', async () => {
    const { reg, create, settings, fb, dataDir } = await rig();
    await settings.patch({ providerConcurrency: { codex: 2 } });
    const parent = await create();
    const child = await reg.create({
      provider: 'codex',
      backend: 'codex-acp',
      repoId: 'r',
      cwd: dataDir,
      origin: 'hub',
      parentId: parent.id,
    });
    await reg.waitFor(child.id, ['idle']);
    fb.lives.at(-1)!.sink.exited(1);
    const other = await create();
    await reg.waitFor(other.id, ['idle']);
    const relaunch = () =>
      reg.relaunchHubTask({
        fromSessionId: parent.id,
        toSessionId: child.id,
        direction: 'task',
        text: 'retry',
      });
    await expect(relaunch()).rejects.toThrow(/session cap/);
    expect(fb.starts).toHaveLength(3);
    await reg.close(other.id);
    await expect(relaunch()).resolves.toMatchObject({ started: true });
    expect(fb.starts).toHaveLength(4);
    await reg.stopAll();
  });

  it('chooses an enabled alternate harness and rejects an explicitly disabled one', async () => {
    const cat = new BackendCatalog(await tempDir(), quiet);
    const fb = fakeBackend();
    for (const id of ['claude-native', 'claude-acp'] as const) {
      cat.register({
        ...fb.backend,
        id,
        probe: async () => ({ ...(await fb.backend.probe()), backend: id, provider: 'claude' }),
      });
    }
    const settings = new SettingsStore(await tempDir());
    await settings.patch({
      backends: {
        'claude-native': { enabled: false },
        'claude-acp': { enabled: true, defaultEffort: 'high' },
      },
    });
    const req = { provider: 'claude', repoId: 'r', cwd: '/tmp' } as const;
    await expect(cat.select(req, settings.get())).resolves.toMatchObject({
      backendId: 'claude-acp',
      effort: 'high',
    });
    await expect(cat.select({ ...req, backend: 'claude-native' }, settings.get())).rejects.toThrow(
      /disabled/,
    );
  });

  it('creates a selected-backend session and records its prompt without waiting for a CLI probe', async () => {
    const { reg, fb, create } = await rig();
    const originalProbe = fb.backend.probe.bind(fb.backend);
    let unblockProbe!: () => void;
    const probeGate = new Promise<void>((resolve) => {
      unblockProbe = resolve;
    });
    const probe = vi.spyOn(fb.backend, 'probe').mockImplementation(async () => {
      await probeGate;
      return originalProbe();
    });

    const creating = create('hello');
    const outcome = await Promise.race([
      creating,
      new Promise<'waiting for probe'>((resolve) => setTimeout(() => resolve('waiting for probe'), 100)),
    ]);
    unblockProbe();
    const s = await creating;

    expect(outcome).not.toBe('waiting for probe');
    expect(probe).not.toHaveBeenCalled();
    expect(reg.items(s.id)[0]).toMatchObject({ kind: 'user', text: 'hello' });
    await eventually(() => fb.lives[0]?.prompts.length === 1);
    await reg.stopAll();
  });

  it('stopAll waits for a start under way, closes its CLI once and refuses new sessions', async () => {
    const { reg, fb, create } = await rig();
    const start = fb.hold();
    const s = await create('hello');
    await tick();
    const stopping = reg.stopAll();
    start.release();
    await stopping;
    expect(fb.lives).toHaveLength(1);
    expect(fb.lives[0]?.closes).toBe(1);
    expect(fb.lives[0]?.prompts).toEqual([]);
    expect(reg.get(s.id)?.state).toBe('stopped');
    await expect(create('again')).rejects.toMatchObject({ code: 'conflict' });
    // A prompt after quit stays pending instead of starting a CLI.
    await reg.prompt(s.id, 'later', 'desktop');
    expect(fb.lives).toHaveLength(1);
  });

  it('does not start a CLI after shutdown begins during connector loading', async () => {
    const { reg, fb, create } = await rig();
    let releaseConnectors!: () => void;
    const connectors = new Promise<[]>((resolve) => {
      releaseConnectors = () => resolve([]);
    });
    const readConnectors = vi.fn(() => connectors);
    reg.setIntegrations(readConnectors);
    const s = await create('hello');
    await eventually(() => readConnectors.mock.calls.length === 1);

    const stopping = reg.stopAll();
    releaseConnectors();
    await stopping;

    expect(fb.starts).toHaveLength(0);
    expect(reg.get(s.id)?.state).toBe('stopped');
    expect(users(reg.items(s.id))).toMatchObject([{ text: 'hello', delivery: 'queued' }]);
  });

  it('waits at shutdown for a CLI detached after a sign-out', async () => {
    const { reg, fb, create } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle']);
    const live = fb.lives[0]!;
    live.reply = () => Promise.reject(failure('signed out', { code: 'auth-expired' }));
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const close = vi.spyOn(live, 'close').mockReturnValue(pending);
    await reg.prompt(s.id, 'keep this', 'desktop');
    await reg.waitFor(s.id, ['login-needed'], { timeoutMs: 2000 });
    await eventually(() => close.mock.calls.length === 1);
    const stopping = reg.stopAll();
    try {
      expect(await Promise.race([stopping.then(() => 'stopped'), tick()])).toBeUndefined();
    } finally {
      release();
      await stopping;
    }
    expect(close).toHaveBeenCalledTimes(1);
    expect(reg.get(s.id)?.state).toBe('login-needed');
  });

  it('waits for the CLI an archive is already closing', async () => {
    const { reg, fb, create } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle']);
    let releaseClose!: () => void;
    const close = new Promise<void>((resolve) => {
      releaseClose = resolve;
    });
    const closing = vi.spyOn(fb.lives[0]!, 'close').mockReturnValue(close);
    const archiving = reg.archive(s.id, true);
    await eventually(() => closing.mock.calls.length === 1);

    const stopping = reg.stopAll();
    try {
      expect(await Promise.race([stopping.then(() => 'stopped'), tick()])).toBeUndefined();
    } finally {
      releaseClose();
      await Promise.all([archiving, stopping]);
    }
    expect(closing).toHaveBeenCalledTimes(1);
  });

  it('archive during a start closes the late CLI once and keeps the session archived', async () => {
    const { reg, fb, create } = await rig();
    const start = fb.hold();
    const s = await create('hello');
    await tick();
    const archiving = reg.archive(s.id, true);
    start.release();
    const summary = await archiving;
    expect(fb.lives[0]?.closes).toBe(1);
    expect(fb.lives[0]?.prompts).toEqual([]);
    expect(summary).toMatchObject({ archived: true, state: 'done' });
    // Late output of the stopped CLI does not reach the archived session.
    const before = reg.items(s.id).length;
    fb.lives[0]?.sink.item('append', {
      kind: 'agent',
      id: 'late',
      at: new Date().toISOString(),
      text: 'late',
    });
    fb.lives[0]?.sink.state('running');
    expect(reg.items(s.id)).toHaveLength(before);
    expect(reg.get(s.id)).toMatchObject({ archived: true, state: 'done' });
  });

  it('archives its sub-agents with it, also those its CLI reports while it is stopped', async () => {
    const { reg, fb, create } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    const live = fb.lives[0];
    if (!live) throw new Error('not started');
    const first = live.sink.subSession('one', 'One');
    const nested = live.sink.childSink(first).subSession('two', 'Two');
    const archiving = reg.archive(s.id, true);
    live.sink.subSession('one', 'One');
    const during = live.sink.subSession('three', 'Three');
    await archiving;
    live.sink.subSession('one', 'One');
    const late = live.sink.subSession('four', 'Four');
    for (const id of [first, nested, during, late])
      expect(reg.get(id)).toMatchObject({ archived: true, state: 'done' });
  });

  it('a nested sub-agent that works again brings back the archived one above it', async () => {
    const { reg, fb, create } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    const sink = fb.lives[0]?.sink;
    if (!sink) throw new Error('not started');
    const outer = sink.subSession('one', 'One');
    const inner = sink.childSink(outer).subSession('two', 'Two');
    sink.childSink(inner).state('done');
    sink.childSink(outer).state('done');
    await reg.archive(outer, true);
    // Only named: both stay put away, and so does one the app never saw.
    sink.subSession('one', 'One', { named: true });
    sink.childSink(outer).subSession('two', 'Two', { named: true });
    const unseen = sink.childSink(outer).subSession('three', 'Three', { named: true });
    for (const id of [outer, inner, unseen])
      expect(reg.get(id)).toMatchObject({ archived: true, state: 'done' });

    sink.childSink(outer).subSession('two', 'Two');
    sink.childSink(inner).state('waiting');
    expect(reg.get(inner)).toMatchObject({ state: 'waiting' });
    expect(reg.get(outer)).toMatchObject({ state: 'done' });
    for (const id of [outer, inner]) expect(reg.get(id)?.archived).toBeUndefined();

    // Being deleted: what its CLI still reports about it brings nothing back.
    const leaf = sink.childSink(inner).subSession('four', 'Four');
    await reg.archive(outer, true);
    const closing = reg.close(inner);
    sink.childSink(outer).subSession('two', 'Two');
    sink.childSink(inner).subSession('four', 'Four');
    expect(reg.get(outer)).toMatchObject({ archived: true, state: 'done' });
    await closing;
    for (const id of [inner, leaf]) expect(reg.get(id)).toBeUndefined();
    // What goes on below a deleted one belongs to the chat.
    const orphan = sink.childSink(outer);
    await reg.close(outer);
    const next = orphan.subSession('two', 'Two');
    expect(reg.get(next)).toMatchObject({ parentId: s.id, state: 'running' });
    // The one above it goes on too: the same sub-agent is not listed twice.
    const replaced = sink.subSession('one', 'One');
    expect(replaced).not.toBe(outer);
    expect(sink.childSink(replaced).subSession('two', 'Two')).toBe(next);
  });

  it('keeps the start of a wait through later status updates and clears it when work resumes', async () => {
    const { reg, fb, create } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    const sink = fb.lives[0]?.sink;
    if (!sink) throw new Error('not started');
    sink.state('waiting', 'waiting for a response');
    const since = reg.get(s.id)?.waitingAt;
    expect(since).toBeTruthy();
    await tick();
    sink.state('waiting', 'still waiting');
    expect(reg.get(s.id)?.waitingAt).toBe(since);
    sink.state('running');
    expect(reg.get(s.id)?.waitingAt).toBeUndefined();
    await reg.stopAll();
  });

  it('remembers when a session stopped working, through archiving and a restart', async () => {
    const { reg, fb, create, dataDir, settings } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    const sink = fb.lives[0]?.sink;
    if (!sink) throw new Error('not started');
    sink.state('running');
    expect(reg.get(s.id)?.inactiveAt).toBeUndefined();
    sink.state('idle');
    const since = reg.get(s.id)?.inactiveAt;
    expect(since).toBeTruthy();
    await tick();
    // Later updates do not count as work.
    sink.state('idle', 'asleep');
    await reg.setAutoDelegate(s.id, true);
    const busy = sink.subSession('one', 'One');
    await reg.stopAll();
    const next = new LiveSessionRegistry({ dataDir, bus: new EventBus(), log: quiet, settings });
    await next.load();
    expect(next.get(s.id)).toMatchObject({ state: 'stopped', inactiveAt: since });
    expect(Date.parse(next.get(busy)?.inactiveAt ?? '')).toBeGreaterThan(Date.parse(since ?? ''));
    await next.archive(s.id, true);
    expect(next.get(s.id)).toMatchObject({ archived: true, inactiveAt: since });
  });

  it('keeps the number of background tasks until its CLI is gone', async () => {
    const { reg, fb, create } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    fb.lives[0]?.sink.info({ background: 2, lingering: 1 });
    fb.lives[0]?.sink.state('idle');
    expect(reg.get(s.id)).toMatchObject({ background: 2, lingering: 1 });
    fb.lives[0]?.sink.exited(0);
    expect(reg.get(s.id)?.background).toBeUndefined();
    expect(reg.get(s.id)?.lingering).toBeUndefined();
    await reg.stopAll();
  });

  it('forgets the background tasks of a CLI that exits while it waits for a login or a limit', async () => {
    const { reg, fb, create } = await rig();
    for (const [i, state] of (['login-needed', 'paused'] as const).entries()) {
      const s = await create();
      await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
      // Once it used a tool, its exit has no tool count to update, which would clear the number by itself.
      fb.lives[i]?.sink.item('append', {
        kind: 'tool',
        id: 't1',
        at: new Date().toISOString(),
        toolCall: { id: 't1', sessionId: s.id, kind: 'shell', title: 'ls', status: 'completed' } as never,
      });
      fb.lives[i]?.sink.info({ background: 1 });
      fb.lives[i]?.sink.state(state);
      expect(reg.get(s.id)?.background, state).toBe(1);
      fb.lives[i]?.sink.exited(1);
      expect(reg.get(s.id)).toMatchObject({ state });
      expect(reg.get(s.id)?.background, state).toBeUndefined();
    }
    await reg.stopAll();
  });

  it('does not load background tasks of an earlier run', async () => {
    const { reg, create, dataDir, settings } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    await reg.stopAll();
    const file = path.join(dataDir, 'sessions', `${s.id}.json`);
    const saved = JSON.parse(await readFile(file, 'utf8'));
    saved.summary.background = 1;
    await writeFile(file, JSON.stringify(saved));
    const next = new LiveSessionRegistry({ dataDir, bus: new EventBus(), log: quiet, settings });
    await next.load();
    expect(next.get(s.id)).toBeDefined();
    expect(next.get(s.id)?.background).toBeUndefined();
  });

  it('puts away sub-agents that an earlier run left under an archived session', async () => {
    const { reg, fb, create, dataDir, settings } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    const kid = fb.lives[0]?.sink.subSession('one', 'One') as string;
    const keep = await create();
    await reg.waitFor(keep.id, ['idle'], { timeoutMs: 2000 });
    const kept = fb.lives[1]?.sink.subSession('two', 'Two') as string;
    await reg.archive(s.id, true);
    await reg.stopAll();
    // As 0.2.32 could leave it: the session archived, its sub-agent not.
    const file = path.join(dataDir, 'sessions', `${kid}.json`);
    const saved = JSON.parse(await readFile(file, 'utf8'));
    delete saved.summary.archived;
    await writeFile(file, JSON.stringify(saved));
    const next = new LiveSessionRegistry({ dataDir, bus: new EventBus(), log: quiet, settings });
    await next.load();
    expect(next.get(kid)?.archived).toBe(true);
    expect(next.get(keep.id)?.archived).toBeUndefined();
    expect(next.get(kept)?.archived).toBeUndefined();
  });

  it('late items of an archived session’s CLI are dropped', async () => {
    const { reg, fb, create } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    await reg.archive(s.id, true);
    const before = reg.items(s.id).length;
    fb.lives[0]?.sink.item('append', { kind: 'agent', id: 'late', at: new Date().toISOString(), text: 'x' });
    expect(reg.items(s.id)).toHaveLength(before);
  });

  it('waits at shutdown for a CLI that was still starting when its session was removed', async () => {
    const { reg, fb, create } = await rig();
    const start = fb.hold();
    const s = await create('hello');
    await eventually(() => fb.starts.length === 1);
    await reg.close(s.id);
    expect(reg.get(s.id)).toBeUndefined();

    const stopping = reg.stopAll();
    try {
      expect(await Promise.race([stopping.then(() => 'stopped'), tick()])).toBeUndefined();
    } finally {
      start.release();
      await stopping;
    }
    expect(fb.lives[0]?.closes).toBe(1);
    expect(fb.lives[0]?.prompts).toEqual([]);
  });

  it('close clears the pending stop deadline', async () => {
    const { reg, fb, create } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    fb.lives[0]?.sink.state('running');
    const set = vi.spyOn(globalThis, 'setTimeout');
    const clear = vi.spyOn(globalThis, 'clearTimeout');
    await reg.cancel(s.id);
    const deadline = set.mock.results.find((_r, i) => set.mock.calls[i]?.[1] === 5_000)?.value;
    expect(deadline).toBeDefined();
    await reg.close(s.id);
    expect(clear).toHaveBeenCalledWith(deadline);
  });

  it('waitFor removes its abort listener once it settles', async () => {
    const { reg, create } = await rig();
    const s = await create();
    const ac = new AbortController();
    await reg.waitFor(s.id, ['idle'], { signal: ac.signal, timeoutMs: 2000 });
    expect(getEventListeners(ac.signal, 'abort')).toHaveLength(0);
  });
});

describe('model and effort picked while the CLI starts', () => {
  it.each(['setModel', 'setEffort'] as const)(
    '%s reaches the CLI that was still starting',
    async (method) => {
      const { reg, fb, create } = await rig();
      const picked: string[] = [];
      const start = fb.backend.start;
      fb.backend.start = async (opts, sink) =>
        Object.assign(await start(opts, sink), {
          [method]: async (value: string) => void picked.push(value),
        });
      const held = fb.hold();
      const s = await create();
      await eventually(() => fb.starts.length);
      const switched = reg[method](s.id, 'high');
      await tick();
      held.release();
      await switched;
      expect(picked).toEqual(['high']);
      expect(reg.get(s.id)?.[method === 'setModel' ? 'model' : 'effort']).toBe('high');
      await reg.stopAll();
    },
  );

  it.each(['setModel', 'setEffort'] as const)(
    '%s back to the first choice during the start wins over the change before it',
    async (method) => {
      const { reg, fb, create } = await rig();
      const kind = method === 'setModel' ? 'model' : 'effort';
      const picked: string[] = [];
      const start = fb.backend.start;
      fb.backend.start = async (opts, sink) =>
        Object.assign(await start(opts, sink), {
          [method]: async (value: string) => void picked.push(value),
        });
      const held = fb.hold();
      const s = await create(undefined, { [kind]: 'low' });
      await eventually(() => fb.starts.length);
      const first = reg[method](s.id, 'high');
      await tick();
      const back = reg[method](s.id, 'low');
      await tick();
      held.release();
      await Promise.all([first, back]);
      expect(picked).toEqual([]);
      expect(reg.get(s.id)?.[kind]).toBe('low');
      await reg.stopAll();
    },
  );

  it.each(['setModel', 'setEffort'] as const)(
    '%s is kept for the retry when that start fails',
    async (method) => {
      const { reg, fb, create } = await rig();
      let failStart = () => {};
      fb.backend.start = () =>
        new Promise((_, reject) => {
          failStart = () => reject(new Error('start failed'));
        });
      const s = await create();
      await eventually(() => reg.get(s.id)?.state === 'starting');
      await tick();
      const switched = reg[method](s.id, 'high');
      await tick();
      failStart();
      await switched;
      expect(reg.get(s.id)?.[method === 'setModel' ? 'model' : 'effort']).toBe('high');
      await reg.stopAll();
    },
  );
});

describe('prompt delivery keeps every prompt with its images', () => {
  it.each(['connected', 'disconnected'])(
    'rechecks Connect authority when the mock CLI starts (%s)',
    async (state) => {
      const { reg, fb, create } = await rig();
      const start = fb.hold();
      const s = await create();
      const connection = new AbortController();
      try {
        await eventually(() => fb.starts.length > 0);
        const connected = () => !connection.signal.aborted;
        await reg.prompt(s.id, 'held', 'device', undefined, false, undefined, connected);
        if (state === 'disconnected') connection.abort();
        start.release();
        await eventually(() => users(reg.items(s.id)).some((i) => i.delivery !== 'queued'));
        const allowed = state === 'connected';
        expect(fb.lives[0]?.prompts).toEqual(allowed ? [{ text: 'held', from: 'device' }] : []);
        expect(users(reg.items(s.id))).toMatchObject([
          { text: 'held', delivery: allowed ? 'sent' : 'not-sent' },
        ]);
      } finally {
        start.release();
        await reg.stopAll();
      }
    },
  );

  it.each(['timer', 'manual'])('clears a disconnected Connect rate retry (%s)', async (trigger) => {
    const { reg, fb, create } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    const live = fb.lives[0] as FakeLive;
    const connection = new AbortController();
    live.reply = async () => {
      live.reply = undefined;
      throw failure('slow down', { code: 'rate-limited', retryAfterSec: 15 });
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const connected = () => !connection.signal.aborted;
      await reg.prompt(s.id, 'remote', 'device', undefined, false, undefined, connected);
      expect(reg.get(s.id)?.state).toBe('waiting');
      connection.abort();
      if (trigger === 'manual') await reg.retry(s.id);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(live.prompts).toHaveLength(1);
      expect(users(reg.items(s.id))).toMatchObject([{ text: 'remote', delivery: 'not-sent' }]);
      expect(reg.get(s.id)).toMatchObject({ state: 'idle', statusLine: 'stopped' });
      await reg.prompt(s.id, 'direct', 'desktop');
      expect(live.prompts.map((p) => p.text)).toEqual(['remote', 'direct']);
      expect(users(reg.items(s.id)).at(-1)?.delivery).toBe('sent');
    } finally {
      vi.useRealTimers();
      await reg.stopAll();
    }
  });

  it('retries a direct prompt waiting behind a revoked Connect prompt', async () => {
    const { reg, fb, create } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    const live = fb.lives[0] as FakeLive;
    const connection = new AbortController();
    let reject!: (error: Error) => void;
    const limited = new Promise<void>((_, fail) => {
      reject = fail;
    });
    live.reply = () => limited;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const connected = () => !connection.signal.aborted;
      await reg.prompt(s.id, 'remote', 'device', undefined, false, undefined, connected);
      await reg.prompt(s.id, 'local', 'desktop');
      live.reply = undefined;
      reject(failure('slow down', { code: 'rate-limited', retryAfterSec: 15 }));
      await vi.advanceTimersByTimeAsync(0);
      expect(reg.get(s.id)?.state).toBe('waiting');
      connection.abort();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(live.prompts.map((p) => p.text)).toEqual(['remote', 'local', 'local']);
      expect(users(reg.items(s.id))).toMatchObject([
        { text: 'remote', delivery: 'not-sent' },
        { text: 'local', delivery: 'sent' },
      ]);
      expect(reg.get(s.id)?.state).toBe('idle');
    } finally {
      vi.useRealTimers();
      await reg.stopAll();
    }
  });

  it('Stop drops a message waiting for a CLI and one still being accepted', async () => {
    const { reg, fb, create } = await rig();
    const start = fb.hold();
    const s = await create();
    await tick();
    await reg.prompt(s.id, 'waiting for startup', 'device');
    const withImage = reg.prompt(s.id, 'still being accepted', 'desktop', [IMG]);
    await reg.cancel(s.id);
    await withImage;
    start.release();
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    expect(users(reg.items(s.id))).toMatchObject([
      { text: 'waiting for startup', delivery: 'not-sent' },
      { text: 'still being accepted', delivery: 'not-sent', images: [{ mimeType: 'image/png' }] },
    ]);
    await eventually(() => Boolean(fb.lives[0]));
    expect(fb.lives[0]?.prompts).toEqual([]);
  });

  it('sends every prompt accepted during the start, in order, each with its own images', async () => {
    const { reg, fb, create } = await rig();
    const start = fb.hold();
    const s = await create('first');
    await tick();
    await reg.prompt(s.id, 'second', 'device', [IMG]);
    await reg.prompt(s.id, 'third', 'desktop');
    expect(users(reg.items(s.id)).map((u) => u.kind === 'user' && u.text)).toEqual([
      'first',
      'second',
      'third',
    ]);
    start.release();
    await eventually(() => fb.lives[0]?.prompts.length === 3);
    const sent = fb.lives[0]?.prompts ?? [];
    expect(sent.map((p) => [p.text, p.from, p.images?.length ?? 0])).toEqual([
      ['first', 'desktop', 0],
      ['second', 'device', 1],
      ['third', 'desktop', 0],
    ]);
    expect(sent[1]?.images?.[0]?.data).toBe(PNG);
  });

  it('loads a legacy single pending prompt', async () => {
    const dataDir = await tempDir();
    const id = '00000000-0000-4000-8000-000000000001';
    const t = new Date().toISOString();
    await mkdir(path.join(dataDir, 'sessions'), { recursive: true });
    await writeFile(
      path.join(dataDir, 'sessions', `${id}.json`),
      JSON.stringify({
        summary: {
          id,
          repoId: 'r',
          worktreePath: dataDir,
          provider: 'codex',
          backend: 'codex-acp',
          title: 't',
          state: 'error',
          mode: 'accept-edits',
          origin: 'user',
          depth: 0,
          statusLine: 'signed out',
          autoDelegate: false,
          createdAt: t,
          updatedAt: t,
        },
        items: [],
        pendingPrompt: 'kept from before',
      }),
    );
    const settings = new SettingsStore(dataDir);
    await settings.load();
    const reg = new LiveSessionRegistry({ dataDir, bus: new EventBus(), log: quiet, settings });
    await reg.load();
    const fb = fakeBackend();
    reg.registerBackend(fb.backend);
    await reg.retry(id);
    expect(fb.lives[0]?.prompts.map((p) => p.text)).toEqual(['kept from before']);
  });

  it('loads an expired login saved by an older version as one, unless it is days old, with its hub messages', async () => {
    const dataDir = await tempDir();
    await mkdir(path.join(dataDir, 'sessions'), { recursive: true });
    const saved = (id: string, at: number) =>
      writeFile(
        path.join(dataDir, 'sessions', `${id}.json`),
        JSON.stringify({
          summary: {
            id,
            repoId: 'r',
            worktreePath: dataDir,
            provider: 'codex',
            backend: 'codex-acp',
            title: 't',
            state: 'error',
            mode: 'accept-edits',
            origin: 'user',
            depth: 0,
            statusLine: 'signed out',
            autoDelegate: false,
            createdAt: new Date(at).toISOString(),
            updatedAt: new Date(at).toISOString(),
          },
          items: [],
          notes: ['A report'],
          heldHub: true,
        }),
      );
    const day = 24 * 60 * 60_000;
    await saved('new', Date.now() - day / 2);
    await saved('old', Date.now() - 3 * day);
    const settings = new SettingsStore(dataDir);
    await settings.load();
    const reg = new LiveSessionRegistry({ dataDir, bus: new EventBus(), log: quiet, settings });
    await reg.load();
    expect(reg.get('new')).toMatchObject({ state: 'login-needed', loginNeededAt: expect.any(String) });
    expect(reg.get('old')?.state).toBe('error');
    // Saved again, the mark that hub messages wait is still there.
    reg.setAutoDelegate('new', true);
    await reg.stopAll();
    const file = await readFile(path.join(dataDir, 'sessions', 'new.json'), 'utf8');
    expect(JSON.parse(file)).toMatchObject({ heldHub: true, notes: ['A report'] });
  });

  it('a CLI that never answers its probe does not hold up a session of another provider', async () => {
    const r = await rig();
    r.reg.registerBackend({
      ...fakeBackend().backend,
      id: 'kimi-acp',
      probe: () => new Promise(() => {}), // hung
    });
    // No backend named: the provider's own CLIs are asked, and only those.
    const s = await r.reg.create({ repoId: 'r', cwd: r.dataDir, provider: 'codex' });
    expect(s.backend).toBe('codex-acp');
    await r.reg.waitFor(s.id, ['idle']);
  });

  it('sending an unsent message sends its images again', async () => {
    const { reg, fb, create } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    const live = fb.lives[0] as FakeLive;
    live.sink.state('running');
    live.reply = () => Promise.reject(Object.assign(new Error('stopped'), { cancelled: true }));
    await reg.prompt(s.id, 'look', 'desktop', [IMG]);
    const item = await eventually(() =>
      reg.items(s.id).find((i) => i.kind === 'user' && i.delivery === 'not-sent'),
    );
    live.reply = undefined;
    live.sink.state('idle');
    await reg.unsent(s.id, item.id, 'send');
    expect(live.prompts.at(-1)?.text).toBe('look');
    expect(live.prompts.at(-1)?.images?.[0]?.data).toBe(PNG);
  });

  it('keeps the images of a prompt that failed signed out, for the resend after sign-in', async () => {
    const { reg, fb, create } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    (fb.lives[0] as FakeLive).reply = () => Promise.reject(failure('signed out', { code: 'auth-expired' }));
    await reg.prompt(s.id, 'look', 'desktop', [IMG]);
    await reg.waitFor(s.id, ['login-needed'], { timeoutMs: 2000 });
    await reg.retry(s.id);
    await eventually(() => fb.lives[1]?.prompts.length === 1);
    expect(fb.lives[1]?.prompts[0]?.images?.[0]?.data).toBe(PNG);
  });

  it.each(['legacy', 'current', 'missing'])(
    'restores pending attachments on restart (%s)',
    async (format) => {
      const { reg, dataDir, fb, create, settings } = await rig();
      const s = await create();
      await reg.waitFor(s.id, ['idle']);
      (fb.lives[0] as FakeLive).reply = () => Promise.reject(failure('signed out', { code: 'auth-expired' }));
      await reg.prompt(s.id, 'look', 'device', [IMG]);
      await reg.waitFor(s.id, ['login-needed']);
      await reg.stopAll();
      const file = path.join(dataDir, 'sessions', `${s.id}.json`);
      const json = await readFile(file, 'utf8');
      expect(json).not.toContain(PNG);
      const saved = JSON.parse(json);
      expect(json).toBe(`${JSON.stringify(saved)}\n`);
      expect(saved.pendingPrompts[0].images).toEqual(users(saved.items)[0]?.images);
      if (format === 'legacy') delete saved.pendingPrompts[0].images;
      if (format === 'missing')
        await unlink(path.join(dataDir, 'session-images', s.id, saved.pendingPrompts[0].images[0].id));
      saved.items.push({
        kind: 'user',
        id: 'outstanding',
        text: 'still in flight',
        at: s.createdAt,
        source: 'desktop',
        delivery: 'queued',
      });
      await writeFile(file, JSON.stringify(saved));
      const restored = new LiveSessionRegistry({ dataDir, bus: new EventBus(), log: quiet, settings });
      restored.registerBackend(fb.backend);
      await restored.load();
      expect(restored.items(s.id).find((it) => it.id === 'outstanding')).toMatchObject({
        delivery: 'unconfirmed',
      });
      await restored.retry(s.id);
      if (format === 'missing') {
        expect(fb.lives[1]?.prompts.map((p) => p.text)).not.toContain('look');
        expect(users(restored.items(s.id)).find((it) => it.text === 'look')).toMatchObject({
          delivery: 'not-sent',
        });
      } else
        expect(fb.lives[1]?.prompts).toMatchObject([
          { text: 'look', from: 'device', images: [{ data: PNG }] },
        ]);
      await restored.stopAll();
    },
  );

  it('forwards a CLI plan limit printed as assistant output', async () => {
    const { reg, fb, create } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    const usage = vi.fn();
    reg.setUsageListener((session, raw) => usage(readAcpUsage(raw, session.backend)));
    const message = "You've reached your 5-hour usage limit";
    fb.lives[0]?.sink.item('append', {
      kind: 'agent',
      id: 'notice',
      at: new Date().toISOString(),
      text: message,
    });
    expect(usage).toHaveBeenCalledWith({ source: 'acp-usage', limitHit: { windowId: 'session', message } });
    await reg.stopAll();
  });

  it('keeps the images of a prompt that hit the usage limit, for Retry', async () => {
    const { reg, fb, create } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    const live = fb.lives[0] as FakeLive;
    live.reply = () => Promise.reject(failure('limit reached', { code: 'limit' }));
    await reg.prompt(s.id, 'look', 'desktop', [IMG]);
    await reg.waitFor(s.id, ['error'], { timeoutMs: 2000 });
    live.reply = undefined;
    await reg.retry(s.id);
    expect(live.prompts).toHaveLength(2);
    expect(live.prompts[1]?.images?.[0]?.data).toBe(PNG);
  });

  it('retries a rate-limited prompt with its images', async () => {
    const { reg, fb, create } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    const live = fb.lives[0] as FakeLive;
    live.reply = () => {
      live.reply = undefined;
      return Promise.reject(failure('slow down', { code: 'rate-limited', retryAfterSec: 0 }));
    };
    await reg.prompt(s.id, 'look', 'desktop', [IMG]);
    await eventually(() => live.prompts.length === 2);
    expect(live.prompts[1]?.images?.[0]?.data).toBe(PNG);
  });
});

describe('deleteArchived (session.delete)', () => {
  it('removes archived sessions with their children and their files, and leaves the rest', async () => {
    const { reg, dataDir, create } = await rig();
    const parent = await create();
    const child = await reg.create({
      repoId: 'r',
      cwd: dataDir,
      provider: 'codex',
      backend: 'codex-acp',
      parentId: parent.id,
    });
    const keep = await create();
    const active = await create();
    await reg.archive(parent.id, true);
    await reg.archive(keep.id, true);
    const { deleted } = await deleteArchived(reg, [parent.id, active.id]);
    expect(deleted).toBe(2);
    expect(reg.get(parent.id)).toBeUndefined();
    expect(reg.get(child.id)).toBeUndefined();
    expect(reg.get(keep.id)).toMatchObject({ archived: true });
    expect(reg.get(active.id)).toBeDefined();
    await expect(readFile(path.join(dataDir, 'sessions', `${parent.id}.json`))).rejects.toThrow();
    await reg.stopAll();
  });

  it('cannot reopen a child after confirmed deletion of its tree begins', async () => {
    const { reg, dataDir, create } = await rig();
    const parent = await create();
    const child = await reg.create({
      repoId: 'r',
      cwd: dataDir,
      provider: 'codex',
      backend: 'codex-acp',
      parentId: parent.id,
    });
    await reg.archive(parent.id, true);
    const removing = deleteArchived(reg, [parent.id]);
    await expect(reg.archive(child.id, false)).rejects.toMatchObject({ code: 'conflict' });
    await expect(removing).resolves.toMatchObject({ deleted: 2 });
    await reg.stopAll();
  });
  it('keeps an archived session that still has an active child', async () => {
    const { reg, dataDir, create } = await rig();
    const parent = await create();
    const child = await reg.create({
      repoId: 'r',
      cwd: dataDir,
      provider: 'codex',
      backend: 'codex-acp',
      parentId: parent.id,
    });
    await reg.archive(parent.id, true);
    await reg.archive(child.id, false);
    expect(await deleteArchived(reg, [parent.id])).toEqual({ deleted: 0, keptBy: [] });
    expect(reg.get(parent.id)).toBeDefined();
    expect(reg.get(child.id)).toBeDefined();
    await reg.stopAll();
  });
});

describe('deleteArchived and the CLI’s own history', () => {
  const started = async (
    reg: LiveSessionRegistry,
    fb: ReturnType<typeof fakeBackend>,
    id: string,
    ext: string,
  ) => {
    await eventually(() => fb.lives.length > 0);
    fb.lives.at(-1)?.sink.externalId(ext);
    await eventually(() => reg.externalIds(id).includes(ext));
  };

  it('starts a chat saved with a choice of integrations with all of them', async () => {
    const { reg, dataDir, create, settings } = await rig();
    const s = await create();
    await reg.stopAll();
    const file = path.join(dataDir, 'sessions', `${s.id}.json`);
    const saved = JSON.parse(await readFile(file, 'utf8'));
    saved.summary.connectorScope = { automation: false, names: [] };
    await writeFile(file, JSON.stringify(saved));

    const again = new LiveSessionRegistry({ dataDir, bus: new EventBus(), log: quiet, settings });
    const fb = fakeBackend();
    again.registerBackend(fb.backend);
    const server = {
      name: 'sentry',
      transport: 'http',
      url: 'https://sentry.invalid/mcp',
      headers: {},
    } as const;
    // What a reader that limits itself to a choice would answer: nothing may be passed to it.
    again.setIntegrations(async (...choice: unknown[]) => (choice[0] ? [] : [server]));
    await again.load();
    try {
      await again.prompt(s.id, 'go on', 'desktop');
      await eventually(() => fb.starts.length > 0);
      expect(fb.starts[0]?.mcpServers).toEqual([server]);
    } finally {
      await again.stopAll();
    }
  });

  it('erases every conversation the chat had, after a restart of the app too', async () => {
    const { reg, fb, dataDir, create, settings } = await rig();
    const s = await create();
    await started(reg, fb, s.id, 'first');
    fb.lives[0]?.sink.externalId('second'); // `/clear`
    await reg.archive(s.id, true);
    await reg.stopAll();
    const again = new LiveSessionRegistry({ dataDir, bus: new EventBus(), log: quiet, settings });
    await again.load();
    const erase = vi.fn(async () => [] as string[]);
    again.registerBackend({ ...fb.backend, deleteExternal: erase });
    expect(await deleteArchived(again, [s.id])).toEqual({ deleted: 1, keptBy: [] });
    expect(erase).toHaveBeenCalledExactlyOnceWith(['first', 'second'], []);
  });

  it('leaves a conversation another chat still continues, and says which CLI kept its copy', async () => {
    const { reg, fb, create } = await rig();
    const erase = vi.fn(async (ids: string[]) => ids);
    fb.backend.deleteExternal = erase;
    const a = await create();
    await started(reg, fb, a.id, 'shared');
    const b = await create();
    await started(reg, fb, b.id, 'shared');
    await reg.archive(a.id, true);
    expect(await deleteArchived(reg, [a.id])).toEqual({ deleted: 1, keptBy: [] });
    expect(erase).not.toHaveBeenCalled();
    await reg.archive(b.id, true);
    expect(await deleteArchived(reg, [b.id])).toEqual({ deleted: 1, keptBy: ['codex-acp'] });
    expect(erase).toHaveBeenCalledWith(['shared'], []);
    await reg.stopAll();
  });
});

describe('deleteArchived, continued', () => {
  const past = { repoId: 'r', provider: 'codex', backend: 'codex-acp', resumeExternalId: 'past' } as const;

  it('a conversation cannot be resumed while its history goes', async () => {
    const { reg, fb, dataDir } = await rig();
    let finish = () => {};
    const erase = vi.fn(
      () =>
        new Promise<string[]>((resolve) => {
          finish = () => resolve([]);
        }),
    );
    fb.backend.deleteExternal = erase;
    const s = await reg.create({ ...past, cwd: dataDir });
    await eventually(() => fb.lives.length === 1);
    await reg.archive(s.id, true);
    const deleting = deleteArchived(reg, [s.id]);
    await eventually(() => erase.mock.calls.length === 1);
    await expect(reg.create({ ...past, cwd: dataDir })).rejects.toThrow(/being deleted/);
    finish();
    expect(await deleting).toEqual({ deleted: 1, keptBy: [] });
    await expect(reg.create({ ...past, cwd: dataDir })).resolves.toBeDefined();
    await reg.stopAll();
  });

  it('says a CLI kept a sub-agent when erasing only that failed', async () => {
    const { reg, fb, create } = await rig();
    fb.backend.deleteExternal = async () => {
      throw new Error('no');
    };
    const parent = await create();
    await eventually(() => fb.lives.length === 1);
    fb.lives[0]?.sink.subSession('agent-1', 'Helper');
    const child = reg.list({ parentId: parent.id })[0];
    await reg.archive(child?.id ?? '', true);
    expect(await deleteArchived(reg, [child?.id ?? ''])).toEqual({ deleted: 1, keptBy: ['codex-acp'] });
    await reg.stopAll();
  });
});

describe('messages while the CLI starts', () => {
  it('are in the chat at once, in order, and all sent when it is up', async () => {
    const { reg, fb, create } = await rig();
    const s = await create();
    await eventually(() => fb.lives.length === 1);
    fb.lives[0]?.sink.exited(1);
    await eventually(() => reg.get(s.id)?.state === 'error');
    const start = fb.hold();
    const sends = [reg.prompt(s.id, 'one', 'desktop'), reg.prompt(s.id, 'two', 'device')];
    const texts = () => users(reg.items(s.id)).map((i) => i.kind === 'user' && i.text);
    await eventually(() => texts().length === 2);
    expect(fb.lives).toHaveLength(1);
    start.release();
    await Promise.all(sends);
    await eventually(() => fb.lives[1]?.prompts.length === 2);
    expect(texts()).toEqual(['one', 'two']);
    expect(fb.lives[1]?.prompts.map((p) => p.text)).toEqual(['one', 'two']);
    expect(fb.lives).toHaveLength(2);
    await reg.stopAll();
  });
});

describe('model cache', () => {
  it('a corrupt agent-models.json is a cache miss, not a failed load', async () => {
    const dataDir = await tempDir();
    await writeFile(path.join(dataDir, 'agent-models.json'), '{ not json');
    const settings = new SettingsStore(dataDir);
    await settings.load();
    const reg = new LiveSessionRegistry({ dataDir, bus: new EventBus(), log: quiet, settings });
    await expect(reg.load()).resolves.toBeUndefined();
  });

  it('refreshes cached models and distinguishes an empty catalog from a probe failure', async () => {
    const write = vi.spyOn(jsonFile, 'writeJson');
    const cat = new BackendCatalog(await tempDir(), quiet);
    const { backend } = fakeBackend();
    const model = { id: 'm', label: 'M' };
    const models = vi
      .fn()
      .mockResolvedValueOnce([model])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('sign-in required'));
    cat.register({ ...backend, models });
    await expect(cat.models('codex-acp')).resolves.toEqual([model]);
    await expect(cat.models('codex-acp')).resolves.toEqual([model]);
    expect(models).toHaveBeenCalledOnce();
    await expect(cat.models('codex-acp', true)).resolves.toEqual([]);
    await expect(cat.models('codex-acp')).resolves.toEqual([]);
    await expect(cat.models('codex-acp', true)).rejects.toThrow('sign-in required');
    const finalWrite = await eventually(() => write.mock.results[1]);
    await finalWrite.value;
  });

  it('writes the model lists in order, ending with the latest', async () => {
    const write = vi.spyOn(jsonFile, 'writeJson');
    const dataDir = await tempDir();
    const cat = new BackendCatalog(dataDir, quiet);
    const list = (n: number): ModelOption[] => [{ id: `m${n}`, label: `Model ${n}` }];
    for (let n = 0; n < 20; n++) cat.learn('codex-acp', list(n));
    const file = path.join(dataDir, 'agent-models.json');
    const finalWrite = await eventually(() => write.mock.results[19]);
    await finalWrite.value;
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ 'codex-acp': list(19) });
  });

  it('logs a model-cache write that fails', async () => {
    const dataDir = await tempDir();
    // A directory where the file should be: the rename fails.
    await mkdir(path.join(dataDir, 'agent-models.json', 'x'), { recursive: true });
    const warn = vi.fn();
    const log: Logger = { ...quiet, warn };
    const cat = new BackendCatalog(dataDir, log);
    cat.learn('codex-acp', [{ id: 'm', label: 'M' }]);
    await eventually(() => warn.mock.calls.length > 0);
    expect(warn.mock.calls[0]?.[0]).toMatch(/model cache/);
  });
});

it('holds a desktop send until the pending approval mode applies and refuses it on failure', async () => {
  const { reg, fb, create } = await rig();
  const s = await create();
  await eventually(() => fb.lives.length === 1);
  const live = fb.lives[0]!;
  for (const failure of [false, true]) {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((ok, fail) => {
      resolve = ok;
      reject = fail;
    });
    const applying = { resolve, reject, promise };
    const mode = live.verifiedMode === 'ask' ? 'accept-edits' : 'ask';
    live.setMode = async (next) => {
      await applying.promise;
      live.verifiedMode = next;
    };
    const changing = reg.setMode(s.id, mode);
    const sending = reg.prompt(s.id, 'message', 'desktop');
    await tick();
    expect(live.prompts).toHaveLength(failure ? 1 : 0);
    if (failure) {
      const result = Promise.allSettled([changing, sending]);
      applying.reject(new Error('mode failed'));
      expect((await result).map((r) => r.status)).toEqual(['rejected', 'rejected']);
    } else {
      applying.resolve();
      await Promise.all([changing, sending]);
    }
    expect(live.prompts).toHaveLength(1);
  }
  await reg.stopAll();
});
