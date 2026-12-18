import { createDecipheriv, createECDH, createHmac, createPublicKey, verify } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { PermissionRequest, SessionSummary, SpawnRequest, WebPushSubscription } from '@aieditor/shared';
import { envVar, notificationPreferencesSchema } from '@aieditor/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../src/core/events.ts';
import { createLogger } from '../src/core/log.ts';
import { CloudflareProvider, judgeProbe } from '../src/modules/remote/cloudflare.ts';
import { Devices } from '../src/modules/remote/devices.ts';
import {
  cloudflareScript,
  FAKE_TS_HOST,
  FAKE_TUNNEL_ID,
  FakeRunner,
  tailscaleScript,
} from '../src/modules/remote/fake.ts';
import { isPushEndpoint, MockRemoteRefused, mockRunner } from '../src/modules/remote/index.ts';
import { approvalNote, PushNotifier } from '../src/modules/remote/notify.ts';
import { CT_WARNING, servePids, serveTargets, TailscaleProvider } from '../src/modules/remote/tailscale.ts';
import { encryptPayload, loadOrCreateVapid, vapidJwt, WebPushSender } from '../src/modules/remote/webpush.ts';
import { WORDS } from '../src/modules/remote/words.ts';
import { HelloLimiter } from '../src/server/auth.ts';
import { eventually } from './support/eventually.ts';
import { tempDir } from './support/tmp.ts';

const log = createLogger('test', true);
const b64u = (s: string) => Buffer.from(s, 'base64url');
const noop = () => {};
const defaultPrefs = () => notificationPreferencesSchema.parse({});

/** Reverse of RFC 8291 encryption, as a user agent would do it. */
function decrypt(body: Buffer, uaPriv: Buffer, authSecret: Buffer): Buffer {
  const salt = body.subarray(0, 16);
  const idlen = body[20] as number;
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(uaPriv);
  const uaPublic = ecdh.getPublicKey();
  const secret = ecdh.computeSecret(asPublic);
  const h = (k: Buffer, d: Buffer) => createHmac('sha256', k).update(d).digest();
  const ikm = h(
    h(authSecret, secret),
    Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]),
  );
  const prk = h(salt, ikm);
  const cek = h(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'binary')).subarray(0, 16);
  const nonce = h(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'binary')).subarray(0, 12);
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  return plain.subarray(0, plain.lastIndexOf(2));
}

function uaKeys() {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const auth = Buffer.alloc(16, 7);
  const sub: WebPushSubscription = {
    endpoint: 'https://web.push.apple.com/QGuQyavX',
    keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') },
  };
  return { sub, priv: ua.getPrivateKey(), auth };
}

describe('web push (RFC 8291 / 8292)', () => {
  it('matches the RFC 8291 Appendix A test vector', () => {
    const body = encryptPayload(
      {
        endpoint: 'https://push.example.net/x',
        keys: {
          p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
          auth: 'BTBZMqHH6r4Tts7J_aSIgg',
        },
      },
      Buffer.from('When I grow up, I want to be a watermelon'),
      {
        salt: b64u('DGv6ra1nlYgDCS1FRnbzlw'),
        serverKeys: {
          priv: b64u('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'),
          pub: b64u(
            'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
          ),
        },
      },
    );
    expect(body.toString('base64url')).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    );
  });

  it('round-trips with a fresh key and signs an ES256 VAPID JWT', async () => {
    const dir = await tempDir();
    const keys = await loadOrCreateVapid(dir);
    expect(await loadOrCreateVapid(dir)).toEqual(keys); // one pair per install
    const { sub, priv, auth } = uaKeys();
    expect(decrypt(encryptPayload(sub, Buffer.from('{"hi":1}')), priv, auth).toString()).toBe('{"hi":1}');

    const jwt = vapidJwt(keys, 'https://web.push.apple.com', 'https://studio-mac.tail1234.ts.net', 1_000_000);
    const [h, c, s] = jwt.split('.') as [string, string, string];
    const pub = b64u(keys.publicKey);
    const key = createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: pub.subarray(1, 33).toString('base64url'),
        y: pub.subarray(33).toString('base64url'),
      },
      format: 'jwk',
    });
    expect(verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, b64u(s))).toBe(
      true,
    );
    const claims = JSON.parse(b64u(c).toString());
    expect(claims).toMatchObject({
      aud: 'https://web.push.apple.com',
      sub: 'https://studio-mac.tail1234.ts.net',
    });
    expect(claims.exp - 1_000_000).toBeLessThanOrEqual(86_400);
    await rm(dir, { recursive: true, force: true });
  });

  it('sends TTL, Topic, aes128gcm and reports 410 as gone', async () => {
    const dir = await tempDir();
    const keys = await loadOrCreateVapid(dir);
    const seen: Array<{ url: string; headers: Record<string, string>; body: Buffer }> = [];
    let status = 201;
    const sender = new WebPushSender({
      keys,
      subject: () => 'mailto:a@example.com',
      fetch: async (url, init) => {
        seen.push({ url, headers: init.headers, body: init.body });
        return { status };
      },
    });
    const { sub, priv, auth } = uaKeys();
    const msg = { web_push: 8030 as const, notification: { title: 't', navigate: 'https://h/x' } };
    expect(await sender.send(sub, msg, { ttl: 600, topic: '3f1c-a9e2-uuid' })).toMatchObject({
      ok: true,
      gone: false,
    });
    const req = seen[0];
    expect(req?.headers).toMatchObject({
      ttl: '600',
      topic: '3f1ca9e2uuid',
      'content-encoding': 'aes128gcm',
    });
    expect(req?.headers.authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);
    expect(JSON.parse(decrypt(req?.body as Buffer, priv, auth).toString())).toEqual(msg);
    status = 410;
    expect(await sender.send(sub, msg, { ttl: 1 })).toMatchObject({ gone: true, ok: false });
    await rm(dir, { recursive: true, force: true });
  });

  it('accepts only real push-service endpoints', () => {
    expect(isPushEndpoint('https://web.push.apple.com/abc')).toBe(true);
    expect(isPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(isPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x')).toBe(true);
    expect(isPushEndpoint('http://web.push.apple.com/abc')).toBe(false);
    expect(isPushEndpoint('https://web.push.apple.com:8443/abc')).toBe(false);
    expect(isPushEndpoint('https://push.apple.com.evil.example/abc')).toBe(false);
    expect(isPushEndpoint('https://127.0.0.1/abc')).toBe(false);
  });
});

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

  it.each([
    ['the keys cannot be read', { sender: () => Promise.reject(new Error('no keys')) }],
    ['there is no address to link to', { appOrigin: () => '' }],
  ])('skips a notification with a warning when %s', async (_why, broken) => {
    const bus = new EventBus();
    const warnings: string[] = [];
    const send = vi.fn(async () => ({ ok: true, gone: false, status: 201 }));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const sub = uaKeys().sub;
    new PushNotifier({
      bus,
      log: { ...log, warn: (m: string) => void warnings.push(m) },
      devices: {
        pushTargets: () => [{ deviceId: 'd1', sub }],
        nativePushTargets: () => [],
        notificationPreferences: defaultPrefs,
      } as unknown as Devices,
      sender: async () => ({ send }) as unknown as WebPushSender,
      repoName: () => 'tide-table',
      appOrigin: () => 'https://h',
      connectedDeviceIds: () => new Set(),
      sessions: () => [],
      ...broken,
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
    expect(warnings).toEqual(['push not sent']);
    expect(send).not.toHaveBeenCalled();
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('sends one login-needed push per provider until every session recovers', async () => {
    const bus = new EventBus();
    const send = vi.fn(async (..._args: unknown[]) => ({ ok: true, gone: false, status: 201 }));
    const notifier = new PushNotifier({
      bus,
      log,
      devices: {
        pushTargets: () => [{ deviceId: 'd1', sub: uaKeys().sub }],
        nativePushTargets: () => [],
        notificationPreferences: defaultPrefs,
      } as unknown as Devices,
      sender: async () => ({ send }) as unknown as WebPushSender,
      repoName: () => 'tide-table',
      appOrigin: () => 'https://h',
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
    await eventually(() => send.mock.calls.length === 1);
    expect(send.mock.calls[0]?.[1]).toMatchObject({
      notification: {
        title: 'Login needed · Claude Code',
        body: 'Log in on your computer. Your sessions are paused until then.',
        navigate: 'https://h/?session=s1',
        tag: 'login-claude',
      },
    });
    expect(send.mock.calls[0]?.[2]).toEqual({ ttl: 86_400, topic: 'login-claude' });

    bus.emit('session.created', { ...session, id: 's2' });
    bus.emit('session.updated', { ...session, id: 's2', state: 'login-needed' });
    bus.emit('session.updated', { ...session, state: 'login-needed', title: 'Still paused' });
    bus.emit('session.created', { ...session, id: 'codex', provider: 'codex' });
    bus.emit('session.updated', { ...session, id: 'codex', provider: 'codex', state: 'login-needed' });
    await eventually(() => send.mock.calls.length === 2);

    bus.emit('session.updated', { ...session, state: 'idle' });
    bus.emit('session.updated', { ...session, id: 's2', state: 'idle' });
    bus.emit('session.created', { ...session, id: 'archived', archived: true });
    bus.emit('session.updated', { ...session, id: 'archived', archived: true, state: 'login-needed' });
    bus.emit('session.created', { ...session, id: 'subagent', origin: 'subagent' });
    bus.emit('session.updated', { ...session, id: 'subagent', origin: 'subagent', state: 'login-needed' });
    bus.emit('session.created', { ...session, id: 's3' });
    bus.emit('session.updated', { ...session, id: 's3', state: 'login-needed' });
    await eventually(() => send.mock.calls.length === 3);
    expect(send.mock.calls).toHaveLength(3);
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
      installBase: () => 'https://h',
    });
    await devices.load();
    devices.start();
    const code = devices.start().code;
    const attempt = await devices.pair({ code, deviceName: 'P', kind: 'installed-app', peer: { key: 'k' } });
    if (!attempt) throw new Error('pair failed');
    await devices.confirm(attempt.pairingId, true);
    const paired = await attempt.result;
    const { sub, priv, auth } = uaKeys();
    await devices.setPush(paired?.deviceId as string, sub);

    const bodies: Buffer[] = [];
    let status = 201;
    const keys = await loadOrCreateVapid(dir);
    const sender = new WebPushSender({
      keys,
      subject: () => 'https://h',
      fetch: async (_u, init) => {
        bodies.push(init.body);
        return { status };
      },
    });
    const notifier = new PushNotifier({
      bus,
      log,
      devices,
      sender: async () => sender,
      repoName: () => 'tide-table',
      appOrigin: () => 'https://studio-mac.tail1234.ts.net',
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
      title: 'Approval needed · tide-table',
      body: 'Claude Code wants to run a command in “Interpolation tests”.',
    });
    bus.emit('permission.requested', req);
    await eventually(() => bodies.length === 1);
    const text = decrypt(bodies[0] as Buffer, priv, auth).toString();
    expect(text).not.toContain('npm');
    expect(JSON.parse(text)).toMatchObject({
      web_push: 8030,
      notification: { navigate: `https://studio-mac.tail1234.ts.net/?session=s1&req=${req.id}` },
    });

    live.add(paired?.deviceId as string);
    bus.emit('permission.requested', { ...req, id: 'req-2' });
    await new Promise((r) => setImmediate(r));
    expect(bodies).toHaveLength(1);
    live.clear();

    const child: SessionSummary = { ...session, id: 's2', parentId: session.id, origin: 'hub' };
    const subagent: SessionSummary = { ...child, id: 's3', origin: 'subagent' };
    bus.emit('session.created', child);
    bus.emit('session.created', subagent);
    bus.emit('permission.requested', { ...req, id: 'req-child', sessionId: child.id });
    await eventually(() => bodies.length === 2);
    expect(JSON.parse(decrypt(bodies[1] as Buffer, priv, auth).toString())).toMatchObject({
      notification: { navigate: 'https://studio-mac.tail1234.ts.net/?session=s2&req=req-child' },
    });

    const idle = { ...session, state: 'idle', statusLine: 'your turn' } as const;
    bus.emit('session.updated', { ...child, state: 'idle' });
    bus.emit('session.updated', { ...subagent, state: 'idle' });
    bus.emit('session.updated', idle);
    bus.emit('session.updated', { ...idle, title: 'Updated title' });
    await eventually(() => bodies.length === 3);
    bus.emit('session.updated', session);
    bus.emit('session.updated', idle);
    await eventually(() => bodies.length === 4);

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
    expect(bodies).toHaveLength(4);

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
    expect(bodies).toHaveLength(4);

    bus.emit('hub.spawnRequested', spawn);
    bus.emit('hub.spawnRequested', { ...spawn, runningChildren: 2 });
    await new Promise((r) => setImmediate(r));
    expect(bodies).toHaveLength(5);
    expect(JSON.parse(decrypt(bodies[4] as Buffer, priv, auth).toString())).toMatchObject({
      notification: {
        title: 'Spawn request · tide-table',
        navigate: 'https://studio-mac.tail1234.ts.net/?session=s1',
      },
    });

    bus.emit('hub.spawnResolved', { requestId: spawn.id, approved: false, by: 'desktop' });
    bus.emit('hub.spawnRequested', spawn);
    await new Promise((r) => setImmediate(r));
    expect(bodies).toHaveLength(6);

    status = 410;
    bus.emit('permission.requested', { ...req, id: 'req-gone' });
    await eventually(() => devices.pushTargets().length === 0);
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
      installBase: () => 'https://h',
      now: () => now,
    });
    const { code } = devices.start();
    now += 5 * 60_000 + 1;
    expect(await devices.pair({ code, deviceName: 'x', kind: 'browser', peer: { key: 'k' } })).toBeNull();
    expect(new Set(WORDS).size).toBe(256);
    expect(WORDS).toHaveLength(256);
    await rm(dir, { recursive: true, force: true });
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
      installBase: () => 'https://h',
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
      installBase: () => 'https://h',
    });
    const { code } = devices.start();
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
