import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { PermissionRequest, SessionSummary, SpawnRequest } from '@aieditor/shared';
import { envVar, notificationPreferencesSchema } from '@aieditor/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../src/core/events.ts';
import { createLogger } from '../src/core/log.ts';
import type { NativeAlert, NativePushSender } from '../src/modules/remote/apns.ts';
import { CloudflareProvider, judgeProbe } from '../src/modules/remote/cloudflare.ts';
import { Devices } from '../src/modules/remote/devices.ts';
import {
  cloudflareScript,
  FAKE_TS_HOST,
  FAKE_TUNNEL_ID,
  FakeRunner,
  tailscaleScript,
} from '../src/modules/remote/fake.ts';
import { MockRemoteRefused, mockRunner } from '../src/modules/remote/index.ts';
import { approvalNote, PushNotifier } from '../src/modules/remote/notify.ts';
import { CT_WARNING, servePids, serveTargets, TailscaleProvider } from '../src/modules/remote/tailscale.ts';
import { WORDS, wordsFor } from '../src/modules/remote/words.ts';
import { HelloLimiter } from '../src/server/auth.ts';
import { eventually } from './support/eventually.ts';
import { tempDir } from './support/tmp.ts';

/** Waiting for more news has its own tests. */
const AT_ONCE = { quietMs: 0, maxMs: 0 };
const log = createLogger('test', true);
const noop = () => {};
const defaultPrefs = () => notificationPreferencesSchema.parse({});

/** A registered iPhone, and a sender that keeps what it would have sent to it. */
const registration = {
  deviceToken: 'ab'.repeat(32),
  capability: 'capability',
  encryptionKey: Buffer.alloc(32, 1).toString('base64url'),
  environment: 'sandbox' as const,
  activities: {},
};
const phone = { deviceId: 'd1', registration };
function fakeSender(gone: () => boolean = () => false) {
  const sendAlert = vi.fn(async (_registration: unknown, _alert: NativeAlert) =>
    gone() ? { ok: false, gone: true, status: 410 } : { ok: true, gone: false, status: 200 },
  );
  return { sendAlert, sender: async () => ({ sendAlert }) as unknown as NativePushSender };
}

/** The sessions as the registry has them, from the same events. */
function seen(bus: EventBus): () => SessionSummary[] {
  const all = new Map<string, SessionSummary>();
  bus.onAny((topic, data) => {
    if (topic === 'session.created' || topic === 'session.updated')
      all.set((data as SessionSummary).id, data as SessionSummary);
    if (topic === 'session.removed') all.delete((data as { sessionId: string }).sessionId);
  });
  return () => [...all.values()];
}

describe('push notifier', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await tempDir();
  });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  it('skips a notification with a warning when the keys cannot be read', async () => {
    const bus = new EventBus();
    const warnings: string[] = [];
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    new PushNotifier({
      gather: AT_ONCE,
      bus,
      log: { ...log, warn: (m: string) => void warnings.push(m) },
      devices: {
        nativePushTargets: () => [phone],
        notificationPreferences: defaultPrefs,
      } as unknown as Devices,
      sender: () => Promise.reject(new Error('no keys')),
      repoName: () => 'tide-table',
      connectedDeviceIds: () => new Set(),
      sessions: () => [],
    });
    bus.emit('permission.requested', {
      id: 'req-1',
      sessionId: 's1',
      title: 'Run npm install',
      kind: 'shell',
      detail: {},
      options: [],
      source: 'acp',
      createdAt: new Date().toISOString(),
    } as PermissionRequest);
    await eventually(() => warnings.length > 0 || unhandled.mock.calls.length > 0);
    await new Promise((r) => setImmediate(r));
    process.off('unhandledRejection', unhandled);
    expect(warnings).toEqual(['native push not sent']);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('keeps provider login notices in the app', async () => {
    const bus = new EventBus();
    const { sender, sendAlert } = fakeSender();
    const notifier = new PushNotifier({
      gather: AT_ONCE,
      bus,
      log,
      devices: {
        nativePushTargets: () => [phone],
        notificationPreferences: defaultPrefs,
      } as unknown as Devices,
      sender,
      repoName: () => 'tide-table',
      connectedDeviceIds: () => new Set(),
      sessions: seen(bus),
      timing: { settleMs: 0, parentMs: 0 },
    });
    const session = {
      id: 's1',
      repoId: 'r1',
      provider: 'claude',
      title: 'Tests',
      state: 'running',
    } as SessionSummary;

    bus.emit('session.created', { ...session, id: 'existing', state: 'login-needed' });
    bus.emit('session.updated', { ...session, id: 'existing', state: 'idle' });
    bus.emit('session.created', session);
    bus.emit('session.updated', { ...session, state: 'login-needed' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(sendAlert).not.toHaveBeenCalled();
    notifier.dispose();
  });

  it('pushes only approvals and completed top-level turns to disconnected devices', async () => {
    const bus = new EventBus();
    const live = new Set<string>();
    const devices = new Devices({
      dataDir: dir,
      bus,
      log,
      dropDevice: noop,
      connectedDeviceIds: () => live,
      address: () => 'https://h',
    });
    await devices.load();
    devices.start();
    const code = devices.start(true).typed!.code;
    const attempt = await devices.pair({ code, deviceName: 'P', kind: 'installed-app', peer: { key: 'k' } });
    if (!attempt) throw new Error('pair failed');
    await devices.confirm(attempt.pairingId, true);
    const paired = await attempt.result;
    await devices.setNativePush(paired?.deviceId as string, registration);

    expect(devices.nativePushTargets()).toHaveLength(0);
    await devices.allowNotifications(paired!.deviceId, true);
    let gone = false;
    const { sender, sendAlert } = fakeSender(() => gone);
    const sent = () => sendAlert.mock.calls.map(([, alert]) => alert);
    const notifier = new PushNotifier({
      gather: AT_ONCE,
      bus,
      log,
      devices,
      sender,
      repoName: () => 'tide-table',
      connectedDeviceIds: () => live,
      sessions: seen(bus),
      timing: { settleMs: 0, parentMs: 0 },
    });
    const session = {
      id: 's1',
      repoId: 'r1',
      provider: 'claude',
      title: 'Interpolation tests',
      updatedAt: new Date().toISOString(),
      state: 'running',
    } as SessionSummary;
    bus.emit('session.created', session);
    const req: PermissionRequest = {
      id: 'req-1',
      sessionId: 's1',
      title: 'Run npm install',
      kind: 'shell',
      detail: { command: 'npm install --save-dev @fast-check/vitest' },
      options: [],
      source: 'acp',
      createdAt: new Date().toISOString(),
    };
    expect(approvalNote(req, session, 'tide-table')).toMatchObject({
      title: 'Permission needed',
      body: 'tide-table · Interpolation tests',
    });
    bus.emit('permission.requested', req);
    await eventually(() => sent().length === 1);
    expect(JSON.stringify(sent()[0])).not.toContain('npm');
    expect(sent()[0]).toMatchObject({ path: `/?session=s1&req=${req.id}` });

    live.add(paired?.deviceId as string);
    bus.emit('permission.requested', { ...req, id: 'req-2' });
    await new Promise((r) => setImmediate(r));
    expect(sent()).toHaveLength(1);
    live.clear();

    const child: SessionSummary = { ...session, id: 's2', parentId: session.id, origin: 'hub' };
    const subagent: SessionSummary = { ...child, id: 's3', origin: 'subagent' };
    bus.emit('session.created', child);
    bus.emit('session.created', subagent);
    bus.emit('permission.requested', { ...req, id: 'req-child', sessionId: child.id });
    await eventually(() => sent().length === 2);
    expect(sent()[1]).toMatchObject({ path: '/?session=s2&req=req-child' });

    const idle = { ...session, state: 'idle', statusLine: 'your turn' } as const;
    bus.emit('session.updated', { ...child, state: 'idle' });
    bus.emit('session.updated', { ...subagent, state: 'idle' });
    bus.emit('session.updated', idle);
    bus.emit('session.updated', { ...idle, title: 'Updated title' });
    await eventually(() => sent().length === 3);
    bus.emit('session.updated', session);
    bus.emit('session.updated', idle);
    await eventually(() => sent().length === 4);

    bus.emit('session.updated', session);
    bus.emit('session.updated', { ...session, state: 'done' });
    bus.emit('session.updated', session);
    bus.emit('session.updated', { ...session, state: 'done', archived: true });
    bus.emit('session.updated', session);
    bus.emit('session.updated', { ...idle, statusLine: 'stopped' });
    bus.emit('session.updated', session);
    bus.emit('session.updated', { ...idle, statusLine: 'interrupted' });
    bus.emit('session.updated', { ...session, statusLine: 'stopping' });
    bus.emit('session.updated', idle);
    bus.emit('session.updated', session);
    bus.emit('session.updated', { ...idle, statusLine: 'error · your turn' });
    bus.emit('session.updated', { ...session, state: 'starting' });
    bus.emit('session.updated', idle);
    bus.emit('session.updated', session);
    bus.emit('session.updated', { ...session, state: 'error' });
    bus.emit('session.item', {
      sessionId: session.id,
      op: 'append',
      item: { kind: 'agent', id: 'output', at: req.createdAt, text: 'Output' },
    });
    bus.emit('usage.updated', {
      provider: 'claude',
      backend: 'claude-native',
      source: 'claude-hooks',
      available: true,
      login: { status: 'unknown', method: null },
      windows: [],
      limitHit: { windowId: 'session' },
      updatedAt: req.createdAt,
    });
    // Nothing is sent: longer than the (zero) wait before "finished".
    await new Promise((r) => setTimeout(r, 20));
    expect(sent()).toHaveLength(4);

    const spawn: SpawnRequest = {
      id: 'sp-1',
      parentSessionId: session.id,
      provider: 'codex',
      title: 't',
      task: 'x',
      worktree: 'new',
      depth: 1,
      autoApprovable: false,
      createdAt: req.createdAt,
      state: 'pending',
    };
    bus.emit('hub.spawnRequested', { ...spawn, state: 'queued' });
    await new Promise((r) => setImmediate(r));
    expect(sent()).toHaveLength(4);

    bus.emit('hub.spawnRequested', spawn);
    bus.emit('hub.spawnRequested', { ...spawn, runningChildren: 2 });
    await new Promise((r) => setImmediate(r));
    expect(sent()).toHaveLength(5);
    expect(sent()[4]).toMatchObject({
      title: 'Permission needed',
      body: 'tide-table · Interpolation tests',
      path: '/?session=s1',
    });

    bus.emit('hub.spawnResolved', { requestId: spawn.id, approved: false, by: 'desktop' });
    bus.emit('hub.spawnRequested', spawn);
    await new Promise((r) => setImmediate(r));
    expect(sent()).toHaveLength(6);

    gone = true;
    bus.emit('permission.requested', { ...req, id: 'req-gone' });
    await eventually(() => devices.nativePushTargets().length === 0);
    notifier.dispose();
  });
});

describe('device authority', () => {
  it('codes expire after 5 minutes; the words list is 256 unique words', async () => {
    const dir = await tempDir();
    let now = 1_000_000;
    const devices = new Devices({
      dataDir: dir,
      bus: new EventBus(),
      log,
      dropDevice: noop,
      connectedDeviceIds: () => new Set(),
      address: () => 'https://h',
      now: () => now,
    });
    const { code } = devices.start(true).typed!;
    now += 5 * 60_000 + 1;
    expect(await devices.pair({ code, deviceName: 'x', kind: 'browser', peer: { key: 'k' } })).toBeNull();
    expect(new Set(WORDS).size).toBe(256);
    expect(WORDS).toHaveLength(256);
    await rm(dir, { recursive: true, force: true });
  });

  it('maps every possible pairing byte to its own distinct word', () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(wordsFor(bytes, bytes.length)).toEqual(WORDS);
    expect(wordsFor(bytes)).toEqual(WORDS.slice(0, 3));
  });

  it('falls back to defaults when stored notification preferences are unreadable', async () => {
    const dir = await tempDir();
    const warnings: string[] = [];
    await writeFile(
      path.join(dir, 'devices.json'),
      JSON.stringify({
        version: 1,
        devices: [
          {
            id: 'newer',
            name: 'N',
            kind: 'browser',
            tokenHash: 'aa',
            createdAt: new Date().toISOString(),
            // Written by a newer build: a field this one does not know.
            notificationPreferences: {
              standard: { approval: true, quietHours: true },
              visual: { liveProgress: true },
            },
          },
          {
            id: 'valid',
            name: 'V',
            kind: 'browser',
            tokenHash: 'bb',
            createdAt: new Date().toISOString(),
            notificationPreferences: { standard: { approval: false }, visual: { followedSessions: ['s1'] } },
          },
        ],
      }),
    );
    const devices = new Devices({
      dataDir: dir,
      bus: new EventBus(),
      log: { ...log, warn: (m: string) => void warnings.push(m) },
      dropDevice: noop,
      connectedDeviceIds: () => new Set(),
      address: () => 'https://h',
    });
    await devices.load();
    const defaults = {
      standard: { approval: true, approvalOnLockScreen: true, finished: true, usageLimit: true },
      visual: { liveProgress: false, runningOnLockScreen: false, followedSessions: [] },
    };
    expect(devices.notificationPreferences('newer')).toEqual(defaults);
    expect(warnings).toEqual(['stored notification preferences are unreadable; using defaults']);
    // What this build does understand is still returned.
    expect(devices.notificationPreferences('valid')).toEqual({
      standard: { ...defaults.standard, approval: false },
      visual: { ...defaults.visual, followedSessions: ['s1'] },
    });
    await rm(dir, { recursive: true, force: true });
  });

  it('a phone that leaves before the desktop confirms is dropped', async () => {
    const dir = await tempDir();
    const bus = new EventBus();
    const outcomes: string[] = [];
    bus.onAny((t, d) => t === 'pairing.resolved' && outcomes.push((d as { outcome: string }).outcome));
    const devices = new Devices({
      dataDir: dir,
      bus,
      log,
      dropDevice: noop,
      connectedDeviceIds: () => new Set(),
      address: () => 'https://h',
    });
    const { code } = devices.start(true).typed!;
    const a = await devices.pair({ code, deviceName: 'x', kind: 'browser', peer: { key: 'k' } });
    a?.abandon();
    expect(await a?.result).toBeNull();
    expect(await devices.confirm(a?.pairingId as string, true)).toBe(false);
    expect(outcomes).toEqual(['cancelled']);
    expect(devices.list()).toEqual([]);
    await rm(dir, { recursive: true, force: true });
  });

  it('hello limiter blocks after 5 failures and backs off exponentially', () => {
    let now = 0;
    const l = new HelloLimiter({ now: () => now });
    for (let i = 0; i < 4; i++) l.failure('a');
    expect(l.retryAfter('a')).toBe(0);
    l.failure('a');
    expect(l.retryAfter('a')).toBe(30_000);
    expect(l.retryAfter('b')).toBe(0);
    now += 30_001;
    for (let i = 0; i < 5; i++) l.failure('a');
    expect(l.retryAfter('a')).toBe(60_000);
    l.success('a');
    expect(l.retryAfter('a')).toBe(0);
  });
});

describe('tailscale provider (fake CLI)', () => {
  it('reports "not installed" without the CLI', async () => {
    const p = new TailscaleProvider(new FakeRunner({ bins: {} }));
    expect(await p.detect()).toMatchObject({ id: 'tailscale', installed: false, ready: false });
  });

  it('runs serve in the foreground and stops it', async () => {
    const run = new FakeRunner(tailscaleScript());
    const p = new TailscaleProvider(run);
    expect(await p.detect()).toMatchObject({
      installed: true,
      ready: true,
      hostname: FAKE_TS_HOST,
      httpsReady: true,
    });
    const steps: string[] = [];
    const res = await p.start({
      appPort: 4871,
      onStep: (s) => steps.push(s),
      onFailure: noop,
    });
    expect(res).toEqual({ appUrl: `https://${FAKE_TS_HOST}` });
    expect(p.warning).toBe(CT_WARNING);
    const serves = run.children.map((c) => c.args.join(' '));
    expect(serves).toEqual(['serve --https=443 http://127.0.0.1:4871']);
    for (const s of serves) expect(s).not.toMatch(/--bg|funnel/);
    expect(steps).toEqual(['detect', 'serve']);
    await p.stop();
    expect(run.alive()).toEqual([]);
  });

  it('after a restart of the computer it opens Tailscale, connects it and waits, once per run of the app', async () => {
    const script = tailscaleScript();
    const running = script.exec;
    // Not open yet → open but disconnected → connected.
    let state: 'closed' | 'Stopped' | 'Running' = 'closed';
    script.exec = (cmd, args) => {
      if (cmd === 'open') {
        state = 'Stopped';
        return { code: 0, stdout: '', stderr: '' };
      }
      if (args[0] === 'up') {
        state = 'Running';
        return { code: 0, stdout: '', stderr: '' };
      }
      if (args[0] !== 'status') return running?.(cmd, args);
      if (state === 'closed') return { code: 1, stdout: '', stderr: 'Tailscale is not running' };
      if (state === 'Stopped')
        return { code: 0, stdout: JSON.stringify({ BackendState: 'Stopped' }), stderr: '' };
      return running?.(cmd, args);
    };
    const run = new FakeRunner(script);
    const p = new TailscaleProvider(run, 'darwin');
    p.wakePollMs = 1;
    const res = await p.start({ appPort: 4871, onStep: noop, onFailure: noop });
    expect(res).toEqual({ appUrl: `https://${FAKE_TS_HOST}` });
    const did = run.calls.map((c) => `${c.cmd} ${c.args.join(' ')}`).filter((c) => !c.includes('status'));
    expect(did).toEqual([
      'open -g -a Tailscale',
      '/fake/tailscale up',
      '/fake/tailscale serve --https=443 http://127.0.0.1:4871',
    ]);

    // The user disconnects Tailscale later: the next start says so and leaves Tailscale alone.
    await p.stop();
    state = 'Stopped';
    run.calls.length = 0;
    await expect(p.start({ appPort: 4871, onStep: noop, onFailure: noop })).rejects.toThrow(
      'Tailscale is stopped',
    );
    expect(run.calls.some((c) => c.args[0] === 'up' || c.cmd === 'open')).toBe(false);
  });

  it('a Tailscale that was connected at the first start is not reconnected after the user disconnects it', async () => {
    const script = tailscaleScript();
    const running = script.exec;
    let stopped = false;
    script.exec = (cmd, args) =>
      stopped && args[0] === 'status'
        ? { code: 0, stdout: JSON.stringify({ BackendState: 'Stopped' }), stderr: '' }
        : running?.(cmd, args);
    const run = new FakeRunner(script);
    const p = new TailscaleProvider(run, 'darwin');
    p.wakePollMs = 1;
    await p.start({ appPort: 4871, onStep: noop, onFailure: noop });
    await p.stop();
    // The user disconnects Tailscale; serving fails and the service retries the start.
    stopped = true;
    run.calls.length = 0;
    await expect(p.start({ appPort: 4871, onStep: noop, onFailure: noop })).rejects.toThrow(
      'Tailscale is stopped',
    );
    expect(run.calls.some((c) => c.args[0] === 'up' || c.cmd === 'open')).toBe(false);
  });

  it('does not try to connect a Tailscale that needs a sign-in', async () => {
    const script = tailscaleScript();
    script.exec = (_cmd, args) =>
      args[0] === 'status'
        ? { code: 0, stdout: JSON.stringify({ BackendState: 'NeedsLogin' }), stderr: '' }
        : { code: 0, stdout: '', stderr: '' };
    const run = new FakeRunner(script);
    const p = new TailscaleProvider(run, 'darwin');
    p.wakePollMs = 1;
    await expect(p.start({ appPort: 1, onStep: noop, onFailure: noop })).rejects.toThrow(
      'Sign in to Tailscale',
    );
    expect(run.calls.every((c) => c.args[0] === 'status')).toBe(true);
  });

  it('surfaces the consent URL and a crash after start', async () => {
    const script = tailscaleScript();
    script.onSpawn = (c) => {
      c.emit(
        'Serve is not enabled on your tailnet. To enable, visit: https://login.tailscale.com/f/serve?node=abc',
      );
      c.emit('Available within your tailnet');
    };
    const run = new FakeRunner(script);
    const p = new TailscaleProvider(run);
    const urls: Array<string | undefined> = [];
    let failure = '';
    await p.start({
      appPort: 1,
      onStep: (_s, u) => urls.push(u),
      onFailure: (e) => {
        failure = e;
      },
    });
    expect(urls).toContain('https://login.tailscale.com/f/serve?node=abc');
    run.children[0]?.emit('backend stopped');
    run.children[0]?.exit(1);
    expect(failure).toMatch(/backend stopped/);
  });

  it('explains how to retry when another Serve session already owns the app port', async () => {
    const script = tailscaleScript();
    script.onSpawn = (child) => {
      child.emit('sending serve config: updating config: listener already exists for port 443');
      child.exit(1);
    };
    const runner = new FakeRunner(script);
    const provider = new TailscaleProvider(runner);
    await expect(provider.start({ appPort: 4871, onStep: noop, onFailure: noop })).rejects.toThrow(
      'Stop the existing Serve session, then try turning on remote access again',
    );
    expect(runner.alive()).toEqual([]);
    expect(
      runner.calls.every(
        ({ args }) => args[0] === 'status' || args[1] === 'status' || args[1] === '--https=443',
      ),
    ).toBe(true);
  });

  it('reopens the same URL after the previous daemon’s foreground sessions release their ports', async () => {
    const script = tailscaleScript();
    const ready = script.onSpawn;
    const ports = new Set(['--https=443']);
    script.onSpawn = (child) => {
      const port = child.args[1] ?? '';
      if (ports.delete(port)) {
        child.emit(
          `sending serve config: updating config: listener already exists for port ${port.split('=')[1]}`,
        );
        child.exit(1);
      } else ready?.(child);
    };
    const runner = new FakeRunner(script);
    const provider = new TailscaleProvider(runner);
    await expect(provider.start({ appPort: 49152, onStep: noop, onFailure: noop })).resolves.toEqual({
      appUrl: `https://${FAKE_TS_HOST}`,
    });
    expect(runner.alive().map((c) => c.args)).toEqual([['serve', '--https=443', 'http://127.0.0.1:49152']]);
    await provider.stop();
    expect(runner.alive()).toEqual([]);
  });

  it('stops a stale Serve session left by a Cadre that died, then takes port 443', async () => {
    const status = JSON.stringify({
      Foreground: {
        abc: { Web: { [`${FAKE_TS_HOST}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:52237' } } } } },
      },
    });
    const ps = [
      '  101 /Applications/Tailscale.app/Contents/MacOS/Tailscale serve --https=443 http://127.0.0.1:52237',
      '  102 /usr/bin/vim notes.txt',
    ].join('\n');
    const script = tailscaleScript();
    const ready = script.onSpawn;
    const tsExec = script.exec;
    let stale = true;
    script.exec = (c, args) => {
      if (c === 'ps') return { code: 0, stdout: stale ? ps : '', stderr: '' };
      if (args[0] === 'serve' && args[1] === 'status')
        return { code: 0, stdout: stale ? status : '{}', stderr: '' };
      return tsExec?.(c, args);
    };
    script.onKill = (pid) => {
      stale = false;
      return pid === 101;
    };
    script.onSpawn = (child) => {
      if (stale) {
        child.emit('listener already exists for port 443');
        child.exit(1);
      } else ready?.(child);
    };
    const runner = new FakeRunner(script);
    const provider = new TailscaleProvider(runner, 'darwin');
    await expect(provider.start({ appPort: 4871, onStep: noop, onFailure: noop })).resolves.toMatchObject({
      appUrl: `https://${FAKE_TS_HOST}`,
    });
    expect(runner.killed).toEqual([101]);
    await provider.stop();
  });

  it('never stops a Serve session whose target still answers', async () => {
    const status = JSON.stringify({
      Foreground: {
        x: { Web: { [`${FAKE_TS_HOST}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } } },
      },
    });
    const script = tailscaleScript();
    const tsExec = script.exec;
    script.listening = new Set([3000]);
    script.exec = (c, args) =>
      args[0] === 'serve' && args[1] === 'status'
        ? { code: 0, stdout: status, stderr: '' }
        : tsExec?.(c, args);
    script.onSpawn = (child) => {
      child.emit('listener already exists for port 443');
      child.exit(1);
    };
    const runner = new FakeRunner(script);
    const provider = new TailscaleProvider(runner, 'darwin');
    await expect(provider.start({ appPort: 4871, onStep: noop, onFailure: noop })).rejects.toThrow(
      'Stop the existing Serve session',
    );
    expect(runner.killed).toEqual([]);
  });

  it('reads Serve targets and matching pids', () => {
    const status = JSON.stringify({
      Foreground: {
        a: { Web: { 'h.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:52237' } } } } },
        b: { Web: { 'h.ts.net:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:5199' } } } } },
      },
    });
    expect(serveTargets(status, 443)).toEqual([52237]);
    expect(serveTargets('not json', 443)).toEqual([]);
    const ps = [
      ' 7 /usr/local/bin/tailscale serve --https=443 http://127.0.0.1:52237',
      ' 8 /usr/local/bin/tailscale serve --https=443 http://127.0.0.1:1',
      ' 9 /bin/echo serve --https=443 http://127.0.0.1:52237',
    ].join('\n');
    expect(servePids(ps, 443, 52237)).toEqual([7]);
  });

  it('cancels a Serve retry during shutdown', async () => {
    const script = tailscaleScript();
    script.onSpawn = (child) => {
      child.emit('listener already exists for port 443');
      child.exit(1);
    };
    const runner = new FakeRunner(script);
    const provider = new TailscaleProvider(runner);
    const rejected = expect(provider.start({ appPort: 4871, onStep: noop, onFailure: noop })).rejects.toThrow(
      'Tailscale setup was stopped',
    );
    await eventually(() => runner.children.length === 1);
    await provider.stop();
    await rejected;
    expect(runner.children).toHaveLength(1);
  });

  it('stops the foreground Serve process even before it reports readiness', async () => {
    const script = tailscaleScript();
    script.onSpawn = noop;
    const runner = new FakeRunner(script);
    const provider = new TailscaleProvider(runner);
    const started = provider.start({ appPort: 4871, onStep: noop, onFailure: noop });
    const rejected = expect(started).rejects.toThrow();
    await eventually(() => runner.alive().length > 0);
    await provider.stop();
    await rejected;
    expect(runner.alive()).toEqual([]);
  });

  it('keeps the admin link when Serve is still waiting for consent at timeout', async () => {
    const url = 'https://login.tailscale.com/f/serve?node=abc';
    const script = tailscaleScript();
    script.onSpawn = (c) => c.emit(`Serve is not enabled on your tailnet. To enable, visit: ${url}`);
    const run = new FakeRunner(script);
    const p = new TailscaleProvider(run);
    p.readyTimeoutMs = 20;
    await expect(p.start({ appPort: 4871, onStep: noop, onFailure: noop })).rejects.toMatchObject({
      actionUrl: url,
    });
    expect(run.alive()).toEqual([]);
  });

  it('waits for HTTPS to be enabled in the admin console before starting Serve', async () => {
    const script = tailscaleScript();
    let httpsEnabled = false;
    script.exec = () => ({
      code: 0,
      stdout: JSON.stringify({
        BackendState: 'Running',
        Self: { DNSName: 'a.b.ts.net.' },
        CertDomains: httpsEnabled ? ['a.b.ts.net'] : null,
      }),
      stderr: '',
    });
    const run = new FakeRunner(script);
    const p = new TailscaleProvider(run);
    const opts = { appPort: 4871, onStep: noop, onFailure: noop };
    expect(await p.detect()).toMatchObject({ ready: true, httpsReady: false });
    await expect(p.start(opts)).rejects.toThrow(/HTTPS certificates in the Tailscale admin console/);
    expect(run.children).toHaveLength(0);

    httpsEnabled = true;
    expect(await p.detect()).toMatchObject({ ready: true, httpsReady: true });
    await expect(p.start(opts)).resolves.toMatchObject({ appUrl: 'https://a.b.ts.net' });
    await p.stop();
  });
});

describe('cloudflare provider (fake CLI)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await tempDir();
  });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  it('keeps the tunnel on a 418 stub until Access refuses, then serves the app', async () => {
    const run = new FakeRunner(cloudflareScript('/home/u'));
    const configs: string[] = [];
    const probes: string[] = [];
    const p = new CloudflareProvider(run, {
      dataDir: dir,
      home: '/home/u',
      probeIntervalMs: 1,
      probe: async (url) => {
        probes.push(url);
        configs.push(await readFile(path.join(dir, 'cloudflared.yml'), 'utf8'));
        return { status: 302, location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login' };
      },
    });
    expect(await p.detect()).toMatchObject({ installed: true, ready: true, version: '2026.11.0' });
    const steps: string[] = [];
    const res = await p.start({
      appPort: 4871,
      hostname: 'code.example.com',
      accessEmail: 'me@example.com',
      onStep: (s) => steps.push(s),
      onFailure: noop,
    });
    expect(res).toEqual({ appUrl: 'https://code.example.com' });
    expect(steps).toEqual(['detect', 'tunnel', 'dns', 'access-test', 'serve']);
    expect(probes).toEqual(['https://code.example.com/api/health']);
    for (const c of configs) {
      expect(c).toContain('http_status:418');
      expect(c).not.toContain('127.0.0.1');
    }
    const live = await readFile(path.join(dir, 'cloudflared.yml'), 'utf8');
    expect(live).toContain('service: http://127.0.0.1:4871');
    expect(live).toContain(`tunnel: ${FAKE_TUNNEL_ID}`);
    const runs = run.calls.filter((c) => c.args.includes('run')).map((c) => c.args.join(' '));
    expect(runs.every((r) => r.includes(`--config ${path.join(dir, 'cloudflared.yml')}`))).toBe(true);
    expect(run.calls.some((c) => c.args.join(' ').includes('.cloudflared/config.yml'))).toBe(false);
    expect(run.alive()).toHaveLength(1);
    await p.stop();
    expect(run.alive()).toHaveLength(0);
  });

  it('stays closed when a request without sign-in gets through', async () => {
    const run = new FakeRunner(cloudflareScript('/home/u'));
    const p = new CloudflareProvider(run, {
      dataDir: dir,
      home: '/home/u',
      probeIntervalMs: 1,
      probe: async () => ({ status: 418, location: null }),
    });
    await expect(
      p.start({
        appPort: 4871,
        hostname: 'code.example.com',
        onStep: noop,
        onFailure: noop,
      }),
    ).rejects.toThrow(/without sign-in reached code\.example\.com/);
    expect(run.alive()).toHaveLength(0);
    const cfg = await readFile(path.join(dir, 'cloudflared.yml'), 'utf8');
    expect(cfg).not.toContain('127.0.0.1');
  });

  it('judges Access probes', () => {
    expect(judgeProbe({ status: 302, location: 'https://x.cloudflareaccess.com/login' })).toBe('refused');
    expect(judgeProbe({ status: 302, location: 'https://evil.example/' })).toBe('retry');
    expect(judgeProbe({ status: 403, location: null })).toBe('refused');
    expect(judgeProbe({ status: 418, location: null })).toBe('open');
    expect(judgeProbe({ status: 530, location: null })).toBe('retry');
  });

  it('rejects a bad hostname and reports "not installed"', async () => {
    const p = new CloudflareProvider(new FakeRunner({ bins: {} }), { dataDir: dir });
    expect(await p.detect()).toMatchObject({ installed: false });
    await expect(
      p.start({ appPort: 1, hostname: 'http://x', onStep: noop, onFailure: noop }),
    ).rejects.toThrow(/hostname/);
  });
});

describe('mock remote providers', () => {
  const ctx = { log: createLogger('test') } as unknown as Parameters<typeof mockRunner>[0];
  it('are off unless asked for, and refused in a packaged build', () => {
    expect(mockRunner(ctx, {})).toBeNull();
    expect(mockRunner(ctx, { [envVar('MOCK_REMOTE')]: '1' })).not.toBeNull();
    expect(() => mockRunner(ctx, { [envVar('MOCK_REMOTE')]: '1', [envVar('PACKAGED')]: '1' })).toThrow(
      MockRemoteRefused,
    );
  });
});
