import { createDecipheriv, createHash, createPublicKey, verify } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  APP_NAME,
  type NotificationPreferences,
  notificationPreferencesSchema,
  type PermissionRequest,
  type SessionSummary,
} from '@aieditor/shared';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { EventBus } from '../src/core/events.ts';
import { createLogger } from '../src/core/log.ts';
import { LINGER_S, NativeActivityNotifier, pushedActivityState } from '../src/modules/remote/activity.ts';
import {
  encryptNativeAlert,
  loadOrCreateRelayKeys,
  type NativeActivityPush,
  type NativeActivityState,
  type NativeAlert,
  NativePushSender,
  PUSHED_STEP,
} from '../src/modules/remote/apns.ts';
import { Devices, type NativePushRegistration } from '../src/modules/remote/devices.ts';
import { approvalActions, PushNotifier } from '../src/modules/remote/notify.ts';
import { eventually } from './support/eventually.ts';
import { tempDir } from './support/tmp.ts';

/** Waiting for more news has its own tests. */
const AT_ONCE = { quietMs: 0, maxMs: 0 };
const log = createLogger('test', true);
const key = Buffer.alloc(32, 4).toString('base64url');
const registration: NativePushRegistration = {
  deviceToken: 'a'.repeat(64),
  capability: 'capability',
  encryptionKey: key,
  environment: 'sandbox',
  pushToStartToken: 'b'.repeat(64),
  activities: { s1: 'c'.repeat(64) },
  createdAt: new Date(0).toISOString(),
};
const defaults = (): NotificationPreferences => notificationPreferencesSchema.parse({});

function decrypt(ciphertext: string): NativeAlert {
  const data = Buffer.from(ciphertext, 'base64url');
  expect(data[0]).toBe(1);
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), data.subarray(1, 13));
  decipher.setAuthTag(data.subarray(data.length - 16));
  return JSON.parse(
    Buffer.concat([decipher.update(data.subarray(13, data.length - 16)), decipher.final()]).toString(),
  ) as NativeAlert;
}

describe('native APNs push', () => {
  it('only offers one-time decisions, never persistent grants, plans or questions', () => {
    const req = {
      kind: 'shell',
      detail: {},
      id: 'r',
      options: [
        { kind: 'allow_always', id: 'always' },
        { kind: 'reject_once', id: 'deny' },
      ],
    } as PermissionRequest;
    expect(approvalActions(req)).toBeUndefined();
    req.options.push({ kind: 'allow_once', id: 'once', label: 'Allow' });
    expect(approvalActions(req)).toEqual({ requestId: 'r', allowOptionId: 'once', denyOptionId: 'deny' });
    expect(approvalActions({ ...req, kind: 'question' })).toBeUndefined();
    expect(approvalActions({ ...req, detail: { tool: 'switch_mode' } })).toBeUndefined();
    expect(approvalActions({ ...req, detail: { tool: 'ExitPlanMode' } })).toBeUndefined();
  });

  it('round-trips the versioned AES-256-GCM envelope used by CryptoKit', () => {
    const alert: NativeAlert = {
      version: 1,
      kind: 'approval',
      title: 'Permission needed',
      body: 'An agent asks to run a command',
      path: '/?session=s1&req=r1',
      sessionId: 's1',
      approval: { requestId: 'r1', allowOptionId: 'allow', denyOptionId: 'deny', authenticate: true },
    };
    const ciphertext = encryptNativeAlert(key, alert, Buffer.alloc(12, 8));
    expect(ciphertext).not.toContain('Approval');
    expect(decrypt(ciphertext)).toEqual(alert);
  });

  it('distinguishes an APNs rejection from an unavailable relay without logging the response body', async () => {
    const dir = await tempDir();
    try {
      const keys = await loadOrCreateRelayKeys(dir);
      for (const detail of [
        { status: 400, private: 'secret' },
        { error: 'relay_unavailable' },
        { status: 'secret' },
      ]) {
        const sender = new NativePushSender({
          keys,
          relayUrl: () => 'https://relay.example',
          fetch: async () => Response.json(detail, { status: 502 }),
        });
        const result = await sender.sendAlert(
          registration,
          {
            version: 1,
            kind: 'finished',
            title: 'Finished',
            body: 'Done',
            path: '/',
          },
          defaults(),
          { ttl: 600, topic: 's1' },
        );
        expect(result.status).toBe(502);
        expect(result.apnsStatus).toBe(detail.status === 400 ? 400 : undefined);
        expect(JSON.stringify(result)).not.toContain('secret');
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('signs the exact relay body and keeps alert text out of it', async () => {
    const dir = await tempDir();
    const keys = await loadOrCreateRelayKeys(dir);
    expect(await loadOrCreateRelayKeys(dir)).toEqual(keys);
    const requests: Array<{ url: string; headers: Record<string, string>; body: Buffer }> = [];
    const sender = new NativePushSender({
      keys,
      relayUrl: () => 'https://relay.example',
      now: () => 1_800_000_000_000,
      fetch: async (url, init) => {
        requests.push({ url, ...init });
        return { status: 200 };
      },
    });
    await sender.sendAlert(
      registration,
      {
        version: 1,
        kind: 'approval',
        title: 'Secret session title',
        body: 'Secret request text',
        path: '/?session=s1&req=r1',
        sessionId: 's1',
        approval: { requestId: 'r1', allowOptionId: 'a', denyOptionId: 'd', authenticate: false },
      },
      defaults(),
      { ttl: 600, topic: 'r1' },
    );
    const request = requests[0];
    expect(request?.url).toBe('https://relay.example/v1/push');
    const raw = request?.body.toString() ?? '';
    expect(raw).not.toContain('Secret');
    const body = JSON.parse(raw) as { deviceToken: string; ciphertext: string };
    expect(body.deviceToken).toBe(registration.deviceToken);
    expect(decrypt(body.ciphertext).approval?.authenticate).toBe(true);
    const timestamp = request?.headers['x-cadre-timestamp'] as string;
    const digest = createHash('sha256')
      .update(request?.body ?? Buffer.alloc(0))
      .digest('base64url');
    const signed = `CADRE-PUSH-V1\n${timestamp}\n${digest}`;
    expect(
      verify(
        'sha256',
        Buffer.from(signed),
        {
          key: createPublicKey({
            key: Buffer.from(keys.publicKey, 'base64url'),
            format: 'der',
            type: 'spki',
          }),
          dsaEncoding: 'ieee-p1363',
        },
        Buffer.from(request?.headers['x-cadre-signature'] ?? '', 'base64url'),
      ),
    ).toBe(true);
    await rm(dir, { recursive: true, force: true });
  });
});

describe('native routing and preferences', () => {
  it('sends enabled permissions and completions, leaving usage pauses in the app', async () => {
    const bus = new EventBus();
    let preferences = defaults();
    let sessions: SessionSummary[] = [];
    const live = new Set<string>();
    const alerts: NativeAlert[] = [];
    const nativeSender = {
      sendAlert: vi.fn(async (_r: unknown, alert: NativeAlert) => {
        alerts.push(alert);
        return { status: 200, ok: true, gone: false };
      }),
    };
    const devices = {
      pushTargets: () => [],
      nativePushTargets: () => [{ deviceId: 'd1', registration }],
      notificationPreferences: () => preferences,
      dropNativePush: vi.fn(),
    } as unknown as Devices;
    const notifier = new PushNotifier({
      gather: AT_ONCE,
      bus,
      log,
      devices,
      sender: async () => {
        throw new Error('web push must not be loaded');
      },
      nativeSender: async () => nativeSender as unknown as NativePushSender,
      repoName: () => 'repo',
      appOrigin: () => 'https://host',
      connectedDeviceIds: () => live,
      sessions: () => sessions,
      timing: { settleMs: 0, parentMs: 0 },
    });
    const request = {
      id: 'r1',
      sessionId: 's1',
      title: 'Run it',
      kind: 'shell',
      detail: {},
      options: [
        { id: 'allow', kind: 'allow_once', label: 'Allow' },
        { id: 'deny', kind: 'reject_once', label: 'Deny' },
      ],
      source: 'acp',
      createdAt: new Date().toISOString(),
    } as PermissionRequest;
    bus.emit('permission.requested', request);
    await eventually(() => alerts.length === 1);
    expect(alerts[0]).toMatchObject({
      title: 'Permission needed',
      kind: 'approval',
      approval: { requestId: 'r1' },
    });

    live.add('d1');
    bus.emit('permission.requested', { ...request, id: 'connected' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(alerts).toHaveLength(1);
    live.clear();

    preferences = notificationPreferencesSchema.parse({ standard: { approval: false } });
    bus.emit('permission.requested', { ...request, id: 'r2' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(alerts).toHaveLength(1);

    preferences = defaults();
    const session = {
      id: 's1',
      repoId: 'repo',
      provider: 'claude',
      title: 'Task',
      state: 'running',
    } as SessionSummary;
    sessions = [session];
    bus.emit('session.created', session);
    const idle = { ...session, state: 'idle' } as SessionSummary;
    sessions = [idle];
    bus.emit('session.updated', idle);
    await eventually(() => alerts.length === 2);
    expect(alerts[1]).toMatchObject({ kind: 'finished', title: 'Completed', body: 'repo · Task' });

    preferences = notificationPreferencesSchema.parse({ standard: { finished: false } });
    const other = { ...session, id: 's2' } as SessionSummary;
    sessions = [other];
    bus.emit('session.created', other);
    const otherIdle = { ...other, state: 'idle' } as SessionSummary;
    sessions = [otherIdle];
    bus.emit('session.updated', otherIdle);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(alerts).toHaveLength(2);

    preferences = defaults();
    sessions = [session];
    bus.emit('session.updated', { ...session, state: 'running' });
    const paused = {
      ...session,
      state: 'paused',
      usagePause: { windowId: 'session', at: new Date().toISOString(), resetsAt: '2026-12-18T12:00:00Z' },
    } as SessionSummary;
    sessions = [paused];
    bus.emit('session.updated', paused);
    await new Promise((resolve) => setImmediate(resolve));
    expect(alerts).toHaveLength(2);
    notifier.dispose();
  });
});

describe('ActivityKit push planning and delivery', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await tempDir();
  });

  async function devicesWithPush(bus: EventBus, connectPeer?: string): Promise<Devices> {
    const devices = new Devices({
      dataDir: dir,
      bus,
      log,
      dropDevice: () => {},
      connectedDeviceIds: () => new Set(),
      installBase: () => 'https://host',
    });
    // Drain final token writes before tempDir removes the fixture at the end of the suite.
    onTestFinished(() => devices.close());
    await devices.load();
    const code = connectPeer ? '12345678' : devices.start().code;
    if (connectPeer) devices.startConnect(connectPeer, code);
    const attempt = await devices.pair({
      code,
      deviceName: 'Phone',
      kind: 'installed-app',
      peer: { key: 'k', connectPeer },
    });
    if (!attempt) throw new Error('pair failed');
    await devices.confirm(attempt.pairingId, true);
    const paired = await attempt.result;
    await devices.allowNotifications(paired!.deviceId, true);
    await devices.setNativePush(paired?.deviceId as string, {
      deviceToken: registration.deviceToken,
      capability: registration.capability,
      encryptionKey: registration.encryptionKey,
      environment: registration.environment,
      pushToStartToken: registration.pushToStartToken,
    });
    await devices.setNativeActivity(paired?.deviceId as string, 's1', 'c'.repeat(64));
    return devices;
  }

  it('remembers a bounded number of activities per phone and drops the oldest', async () => {
    const devices = await devicesWithPush(new EventBus());
    const id = devices.list()[0]?.id as string;
    for (let i = 0; i < 70; i++) await devices.setNativeActivity(id, `k${i}`, 'd'.repeat(64));
    const keys = Object.keys(devices.get(id)?.nativePush?.activities ?? {});
    expect(keys).toHaveLength(64);
    expect([keys[0], keys.at(-1)]).toEqual(['k6', 'k69']);
  });

  it('keeps Connect approval alerts informational even when a direct phone would get buttons', async () => {
    const bus = new EventBus();
    const devices = await devicesWithPush(bus, 'fixture-peer');
    const id = devices.nativePushTargets()[0]!.deviceId;
    const alerts: NativeAlert[] = [];
    const notifier = new PushNotifier({
      gather: AT_ONCE,
      bus,
      log,
      devices,
      sender: async () => {
        throw new Error('unexpected web push');
      },
      nativeSender: async () =>
        ({
          sendAlert: async (_r: unknown, alert: NativeAlert) => {
            alerts.push(alert);
            return { ok: true, status: 200, gone: false };
          },
        }) as unknown as NativePushSender,
      repoName: () => 'repo',
      appOrigin: () => 'https://host',
      connectedDeviceIds: () => new Set(),
      sessions: () => [],
    });
    try {
      bus.emit('permission.requested', {
        id: 'r',
        sessionId: 's1',
        title: 'Run',
        kind: 'shell',
        detail: {},
        options: [
          { id: 'allow', kind: 'allow_once', label: 'Allow' },
          { id: 'deny', kind: 'reject_once', label: 'Deny' },
        ],
        source: 'acp',
        createdAt: new Date().toISOString(),
      } as PermissionRequest);
      await eventually(() => alerts.length === 1);
      expect(alerts[0]?.kind).toBe('approval');
      expect(alerts[0]?.approval).toBeUndefined();
      expect(devices.notificationPreferences(id).standard.approvalOnLockScreen).toBe(false);
    } finally {
      notifier.dispose();
    }
  });

  it('uses one summary token across projects, alerts once per waiting period and ends quietly', async () => {
    const bus = new EventBus();
    const devices = await devicesWithPush(bus);
    const id = devices.nativePushTargets()[0]!.deviceId;
    await devices.setSummary(id, true);
    const pushes: NativeActivityPush[] = [];
    const sendAlert = vi.fn();
    const sender = {
      sendAlert,
      sendActivity: async (_r: unknown, push: NativeActivityPush) => {
        pushes.push(push);
        return { ok: true, status: 200, gone: false };
      },
    } as unknown as NativePushSender;
    const notifier = new NativeActivityNotifier({
      gather: AT_ONCE,
      bus,
      devices,
      sender: async () => sender,
      connectedDeviceIds: () => new Set(),
      log,
    });
    const notes = new PushNotifier({
      gather: AT_ONCE,
      bus,
      devices,
      log,
      nativeSender: async () => sender,
      sender: async () => {
        throw Error('unexpected web push');
      },
      repoName: () => 'Private',
      appOrigin: () => 'https://example.test',
      connectedDeviceIds: () => new Set(),
      sessions: () => [a, b],
    });
    onTestFinished(() => {
      notifier.dispose();
      notes.dispose();
    });
    const now = new Date().toISOString();
    const a = {
      id: 'a',
      repoId: 'repo',
      title: 'Private',
      state: 'running',
      createdAt: now,
      updatedAt: now,
    } as SessionSummary;
    const b = { ...a, id: 'b', repoId: 'repo2' };
    bus.emit('session.created', a);
    await eventually(() => pushes.length === 1);
    expect(pushes[0]?.attributes?.key).toBe('cadre-inbox');
    bus.emit('session.created', b);
    await devices.setNativeActivity(id, 'cadre-inbox', 'd'.repeat(64));
    await eventually(() => pushes.length === 2);
    expect(pushes[1]?.contentState.summary).toEqual({ working: 2, waiting: 0, done: 0, projects: 2 });
    const req = {
      id: 'req',
      sessionId: 'a',
      kind: 'question',
      detail: {},
      options: [],
      createdAt: now,
    } as unknown as PermissionRequest;
    bus.emit('permission.requested', req);
    await eventually(() => pushes.length === 3);
    bus.emit('permission.requested', { ...req, id: 'other', sessionId: 'b' });
    await eventually(() => pushes.length === 4);
    expect(pushes[3]?.contentState.summary?.waiting).toBe(2);
    bus.emit('permission.resolved', {
      sessionId: 'a',
      requestId: 'req',
      by: 'desktop',
      outcome: 'selected',
      optionId: 'ok',
    });
    bus.emit('permission.resolved', {
      sessionId: 'b',
      requestId: 'other',
      by: 'desktop',
      outcome: 'selected',
      optionId: 'ok',
    });
    await eventually(() => pushes.length === 5);
    bus.emit('session.updated', { ...a, state: 'idle' });
    await eventually(() => pushes.length === 6);
    bus.emit('session.updated', { ...b, state: 'idle' });
    await eventually(() => pushes.length === 7);
    expect(pushes.map((p) => p.event)).toEqual([
      'start',
      'update',
      'update',
      'update',
      'update',
      'update',
      'end',
    ]);
    expect(pushes.filter((p) => p.notify)).toEqual([pushes[2]]);
    expect(pushes[6]?.contentState.summary?.done).toBe(2);
    expect(sendAlert).not.toHaveBeenCalled();
    expect(JSON.stringify(pushes)).not.toContain('Private');
    expect(new Set(pushes.map((p) => p.timestamp)).size).toBe(pushes.length);
  });

  it('gathers card changes into one push, and sends none for what cancels out or for tool calls', async () => {
    vi.useFakeTimers();
    const bus = new EventBus();
    const devices = await devicesWithPush(bus);
    const id = devices.nativePushTargets()[0]!.deviceId;
    await devices.setSummary(id, true);
    await devices.setNativeActivity(id, 'cadre-inbox', 'd'.repeat(64));
    const pushes: NativeActivityPush[] = [];
    const notifier = new NativeActivityNotifier({
      bus,
      devices,
      sender: async () =>
        ({
          sendActivity: async (_r: unknown, push: NativeActivityPush) => {
            pushes.push(push);
            return { ok: true, status: 200, gone: false };
          },
        }) as unknown as NativePushSender,
      connectedDeviceIds: () => new Set(),
      log,
    });
    onTestFinished(() => {
      notifier.dispose();
      vi.useRealTimers();
    });
    const now = new Date().toISOString();
    const session = (key: string, over: Partial<SessionSummary> = {}) =>
      ({
        id: key,
        repoId: 'repo',
        state: 'running',
        createdAt: now,
        updatedAt: now,
        ...over,
      }) as SessionSummary;
    for (const key of ['a', 'b', 'c']) bus.emit('session.created', session(key));
    await vi.advanceTimersByTimeAsync(19_000);
    expect(pushes).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pushes.map((p) => p.contentState.summary)).toEqual([
      { working: 3, waiting: 0, done: 0, projects: 1 },
    ]);

    // An hour of tool calls, and a question answered at the desk.
    for (let i = 1; i <= 360; i++) {
      bus.emit('session.updated', session('a', { toolCount: i }));
      await vi.advanceTimersByTimeAsync(10_000);
    }
    const ask = (requestId: string) =>
      bus.emit('permission.requested', {
        id: requestId,
        sessionId: 'a',
        kind: 'shell',
        detail: {},
        options: [],
        createdAt: now,
      } as unknown as PermissionRequest);
    ask('one');
    await vi.advanceTimersByTimeAsync(10_000);
    bus.emit('permission.resolved', {
      sessionId: 'a',
      requestId: 'one',
      outcome: 'selected',
      by: 'desktop',
    } as never);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(pushes).toHaveLength(1);

    ask('two');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(pushes).toHaveLength(2);
    expect(pushes[1]).toMatchObject({ notify: true, contentState: { kind: 'waiting' } });
  });

  it('retries a refused summary alert, stops once answered and drops expired chats by itself', async () => {
    vi.useFakeTimers();
    const bus = new EventBus();
    const devices = await devicesWithPush(bus);
    const id = devices.nativePushTargets()[0]!.deviceId;
    await devices.setSummary(id, true);
    await devices.setNativeActivity(id, 'cadre-inbox', 'd'.repeat(64));
    const pushes: NativeActivityPush[] = [];
    let status = 503;
    const notifier = new NativeActivityNotifier({
      gather: AT_ONCE,
      bus,
      devices,
      sender: async () =>
        ({
          sendActivity: async (_r: unknown, push: NativeActivityPush) => {
            pushes.push(push);
            return { ok: status === 200, status, gone: false };
          },
        }) as unknown as NativePushSender,
      connectedDeviceIds: () => new Set(),
      log,
    });
    onTestFinished(() => {
      notifier.dispose();
      vi.useRealTimers();
    });
    const now = new Date().toISOString();
    const request = (requestId: string) =>
      ({
        id: requestId,
        sessionId: 'a',
        kind: 'question',
        detail: {},
        options: [],
        createdAt: now,
      }) as unknown as PermissionRequest;
    const answer = (requestId: string) =>
      bus.emit('permission.resolved', {
        sessionId: 'a',
        requestId,
        by: 'desktop',
        outcome: 'selected',
        optionId: 'ok',
      });
    const a = {
      id: 'a',
      repoId: 'repo',
      title: 'A',
      state: 'running',
      createdAt: now,
      updatedAt: now,
    } as SessionSummary;
    status = 200;
    bus.emit('session.created', a);
    await vi.advanceTimersByTimeAsync(0);
    status = 503;
    bus.emit('permission.requested', request('one'));
    await vi.advanceTimersByTimeAsync(0);
    expect(pushes.filter((p) => p.notify)).toHaveLength(1);
    status = 200;
    await vi.advanceTimersByTimeAsync(1000);
    expect(pushes.filter((p) => p.notify)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(pushes.filter((p) => p.notify)).toHaveLength(2);

    answer('one');
    await vi.advanceTimersByTimeAsync(0);
    status = 503;
    bus.emit('permission.requested', request('two'));
    await vi.advanceTimersByTimeAsync(0);
    status = 200;
    answer('two');
    await vi.advanceTimersByTimeAsync(600_000);
    expect(pushes.filter((p) => p.notify)).toHaveLength(3);

    bus.emit('permission.requested', request('three'));
    await vi.advanceTimersByTimeAsync(0);
    expect(pushes.filter((p) => p.notify)).toHaveLength(4);
    answer('three');
    bus.emit('permission.requested', request('four'));
    await vi.advanceTimersByTimeAsync(0);
    expect(pushes.filter((p) => p.notify)).toHaveLength(5);
    answer('four');
    await vi.advanceTimersByTimeAsync(0);

    const ended = new Date().toISOString();
    bus.emit('session.created', { ...a, id: 'b', state: 'idle', inactiveAt: ended, updatedAt: ended });
    await vi.advanceTimersByTimeAsync(0);
    expect(pushes.at(-1)?.contentState.summary).toMatchObject({ working: 1, done: 1 });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(pushes.at(-1)?.contentState.summary).toMatchObject({ working: 1, done: 0 });
  });

  it('gives simultaneous summary changes the same saved or failed outcome', async () => {
    const devices = await devicesWithPush(new EventBus());
    const { deviceId } = devices.nativePushTargets()[0]!;
    const both = [devices.setSummary(deviceId, true), devices.setSummary(deviceId, true)];
    let settled = false;
    void both[1]!.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    await Promise.all(both);
    expect(devices.nativePushTargets()[0]?.registration.summary).toBe(true);
  });

  it('rings for a new question while the previous alert is still being sent', async () => {
    const bus = new EventBus();
    const devices = await devicesWithPush(bus);
    const id = devices.nativePushTargets()[0]!.deviceId;
    await devices.setSummary(id, true);
    await devices.setNativeActivity(id, 'cadre-inbox', 'd'.repeat(64));
    const pushes: NativeActivityPush[] = [];
    let release = (): void => {};
    let hold = true;
    const live = new Set<string>();
    const notifier = new NativeActivityNotifier({
      gather: AT_ONCE,
      bus,
      devices,
      sender: async () =>
        ({
          sendActivity: async (_r: unknown, push: NativeActivityPush) => {
            pushes.push(push);
            if (push.notify && hold)
              await new Promise<void>((r) => {
                release = r;
              });
            return { ok: true, status: 200, gone: false };
          },
        }) as unknown as NativePushSender,
      // Follows the sessions, but not the questions.
      connectedDeviceIds: (topic) => (topic ? new Set() : live),
      log,
    });
    onTestFinished(() => notifier.dispose());
    const now = new Date().toISOString();
    const ask = (requestId: string) =>
      bus.emit('permission.requested', {
        id: requestId,
        sessionId: 'a',
        kind: 'question',
        detail: {},
        options: [],
        createdAt: now,
      } as unknown as PermissionRequest);
    const answer = (requestId: string) =>
      bus.emit('permission.resolved', {
        sessionId: 'a',
        requestId,
        by: 'desktop',
        outcome: 'selected',
        optionId: 'ok',
      });
    const rings = () => pushes.filter((p) => p.notify).length;
    bus.emit('session.created', {
      id: 'a',
      repoId: 'repo',
      title: 'A',
      state: 'running',
      createdAt: now,
      updatedAt: now,
    } as SessionSummary);
    await eventually(() => pushes.length === 1);
    ask('one');
    await eventually(() => rings() === 1);
    answer('one');
    ask('two');
    hold = false;
    release();
    await eventually(() => rings() === 2);
    answer('two');
    live.add(id);
    ask('three');
    live.clear();
    bus.emit('devices.changed', undefined as never);
    await eventually(() => rings() === 3);
  });

  it('keeps the summary mode when the phone registers again', async () => {
    const devices = await devicesWithPush(new EventBus());
    const { deviceId, registration } = devices.nativePushTargets()[0]!;
    await devices.setSummary(deviceId, true);
    await devices.setNativeActivity(deviceId, 'cadre-inbox', 'd'.repeat(64));
    const { activities: _, createdAt: __, summary: ___, ...payload } = registration;
    await devices.setNativePush(deviceId, payload);
    const next = devices.nativePushTargets()[0]!.registration;
    expect(next.summary).toBe(true);
    expect(next.activities).toEqual({ 'cadre-inbox': 'd'.repeat(64) });
  });

  it('only routes to desktop-approved recipients and drops permission immediately', async () => {
    const devices = await devicesWithPush(new EventBus());
    const first = devices.nativePushTargets()[0]!;
    const b = await devices.pair({
      code: devices.start().code,
      deviceName: 'B',
      kind: 'installed-app',
      peer: { key: 'B' },
    });
    await devices.confirm(b!.pairingId, true);
    const second = (await b!.result)!.deviceId;
    await devices.setNativePush(second, {
      deviceToken: 'e'.repeat(64),
      encryptionKey: key,
      environment: 'sandbox',
      capability: 'other',
    });
    expect(devices.nativePushTargets().map((t) => t.deviceId)).toEqual([first.deviceId]);
    const deny = devices.allowNotifications(first.deviceId, false);
    expect(devices.nativePushTargets()).toEqual([]);
    await deny;
    await devices.allowNotifications(second, true);
    await devices.load();
    expect(devices.nativePushTargets().map((t) => t.deviceId)).toEqual([second]);
  });

  it('never exposes a failed desktop permission grant', async () => {
    const devices = await devicesWithPush(new EventBus());
    const { deviceId } = devices.nativePushTargets()[0]!;
    await devices.allowNotifications(deviceId, false);
    const file = join(dir, 'devices.json');
    await rm(file);
    await mkdir(file);
    const grant = devices.allowNotifications(deviceId, true);
    expect(devices.notificationsAllowed(deviceId)).toBe(false);
    await expect(grant).rejects.toThrow();
    expect(devices.nativePushTargets()).toEqual([]);
  });

  it('blocks a revoked target immediately, reports a failed save and supports durable retry', async () => {
    const devices = await devicesWithPush(new EventBus());
    const { deviceId } = devices.nativePushTargets()[0]!;
    const file = join(dir, 'devices.json');
    await rm(file);
    await mkdir(file);
    await expect(devices.revoke(deviceId)).rejects.toThrow();
    expect(devices.nativePushTargets()).toEqual([]);
    expect(devices.has(deviceId)).toBe(false);
    await rm(file, { recursive: true });
    expect(await devices.revoke(deviceId)).toBe(true);
    await devices.load();
    expect(devices.list()).toEqual([]);
  });

  it('drops activity destinations when the registered phone or pairing changes', async () => {
    const devices = await devicesWithPush(new EventBus());
    const { deviceId, registration: r } = devices.nativePushTargets()[0]!;
    const { activities: _, createdAt: __, ...input } = r;
    await devices.setNativePush(deviceId, { ...input, deviceToken: 'e'.repeat(64) });
    expect(devices.get(deviceId)?.nativePush?.activities).toEqual({});
    await devices.setNativeActivity(deviceId, 's2', 'c'.repeat(64));
    await devices.setNativePush(deviceId, {
      ...input,
      deviceToken: 'e'.repeat(64),
      encryptionKey: 'z'.repeat(43),
    });
    expect(devices.get(deviceId)?.nativePush?.activities).toEqual({});
  });

  it('rejects unsaved tokens and allows an identical retry after storage recovers', async () => {
    const devices = await devicesWithPush(new EventBus());
    const { deviceId, registration } = devices.nativePushTargets()[0]!;
    const file = join(dir, 'devices.json');
    await rm(file);
    await mkdir(file);
    const token = 'e'.repeat(64) + '.' + 'A'.repeat(86);
    await expect(devices.setNativeActivity(deviceId, 's1', token)).rejects.toThrow();
    expect(devices.get(deviceId)?.nativePush).toBe(registration);
    await rm(file, { recursive: true });
    await devices.setNativeActivity(deviceId, 's1', token);
    await devices.load();
    expect(devices.get(deviceId)?.nativePush?.activities.s1).toBe(token);
    await devices.dropNativePush(deviceId, devices.get(deviceId)!.nativePush!);
    await expect(devices.setNativeActivity(deviceId, 's1', token)).rejects.toThrow(/Register native/);
    await devices.setNativeActivity(deviceId, 's1', null);
  });

  it('remembers a delivered start while desktop approval is being saved', async () => {
    const bus = new EventBus();
    const devices = await devicesWithPush(bus);
    const id = devices.nativePushTargets()[0]!.deviceId;
    await devices.setNotificationPreferences(
      id,
      notificationPreferencesSchema.parse({ visual: { liveProgress: true } }),
    );
    await devices.setNativeActivity(id, 's1', null);
    let saving: Promise<void> | undefined;
    const sendActivity = vi.fn(async () => {
      saving ??= devices.allowNotifications(id, true);
      return { status: 200, ok: true, gone: false };
    });
    const notifier = new NativeActivityNotifier({
      gather: AT_ONCE,
      bus,
      devices,
      sender: async () => ({ sendActivity }) as unknown as NativePushSender,
      connectedDeviceIds: () => new Set(),
      log,
    });
    try {
      bus.emit('session.created', {
        id: 's2',
        state: 'running',
        createdAt: new Date().toISOString(),
      } as SessionSummary);
      await eventually(() => sendActivity.mock.calls.length >= 1);
      await saving;
      bus.emit('session.updated', {
        id: 's2',
        state: 'running',
        createdAt: new Date().toISOString(),
      } as SessionSummary);
      await new Promise((resolve) => setImmediate(resolve));
      expect(sendActivity).toHaveBeenCalledOnce();
    } finally {
      notifier.dispose();
    }
  });

  it('starts fresh when the phone moves from sandbox to production', async () => {
    const bus = new EventBus();
    const devices = await devicesWithPush(bus);
    const id = devices.nativePushTargets()[0]!.deviceId;
    await devices.setNotificationPreferences(
      id,
      notificationPreferencesSchema.parse({ visual: { liveProgress: true } }),
    );
    const sendActivity = vi.fn(async () => ({ status: 200, ok: true, gone: false }));
    const notifier = new NativeActivityNotifier({
      gather: AT_ONCE,
      bus,
      devices,
      sender: async () => ({ sendActivity }) as unknown as NativePushSender,
      connectedDeviceIds: () => new Set(),
      log,
    });
    try {
      bus.emit('session.created', {
        id: 's2',
        state: 'running',
        createdAt: new Date().toISOString(),
      } as SessionSummary);
      await eventually(() => sendActivity.mock.calls.length === 1);
      await devices.setNativePush(id, { ...registration, environment: 'production' });
      await eventually(() => sendActivity.mock.calls.length === 2);
      expect(sendActivity).toHaveBeenLastCalledWith(
        expect.objectContaining({ environment: 'production' }),
        expect.objectContaining({ event: 'start' }),
      );
    } finally {
      notifier.dispose();
    }
  });

  it('updates and ends an activity, and starts one with the push-to-start token', async () => {
    const bus = new EventBus();
    const devices = await devicesWithPush(bus);
    const id = devices.nativePushTargets()[0]?.deviceId as string;
    await devices.setNotificationPreferences(
      id,
      notificationPreferencesSchema.parse({ visual: { runningOnLockScreen: true } }),
    );
    const pushes: NativeActivityPush[] = [];
    const sender = {
      sendActivity: async (_r: unknown, push: NativeActivityPush) => {
        pushes.push(push);
        return { status: 200, ok: true, gone: false };
      },
    };
    const notifier = new NativeActivityNotifier({
      gather: AT_ONCE,
      bus,
      devices,
      sender: async () => sender as unknown as NativePushSender,
      connectedDeviceIds: () => new Set(),
      log,
    });
    const session = {
      id: 's1',
      repoId: 'repo',
      provider: 'claude',
      title: 'Secret title',
      state: 'running',
      createdAt: new Date(1_800_000_000_000).toISOString(),
    } as SessionSummary;
    bus.emit('session.created', session);
    await eventually(() => pushes.length === 1);
    expect(pushes[0]).toMatchObject({ event: 'update', deviceToken: 'c'.repeat(64) });
    expect(JSON.stringify(pushes[0])).not.toContain('Secret title');

    const request = {
      id: 'r1',
      sessionId: 's1',
      title: 'Secret request',
      kind: 'shell',
      detail: {},
      options: [
        { id: 'allow', kind: 'allow_once', label: 'Allow' },
        { id: 'deny', kind: 'reject_once', label: 'Deny' },
      ],
      source: 'acp',
      createdAt: new Date(1_800_000_000_000).toISOString(),
    } as PermissionRequest;
    bus.emit('permission.requested', request);
    await eventually(() => pushes.length === 2);
    expect(pushes[1]?.contentState).toMatchObject({
      kind: 'waiting',
      step: 'Permission needed',
      request: { id: 'r1', title: 'Permission needed' },
    });
    bus.emit('permission.resolved', {
      requestId: 'r1',
      sessionId: 's1',
      outcome: 'selected',
      optionId: 'allow',
      by: 'device',
    });
    await eventually(() => pushes.length === 3);
    bus.emit('session.updated', { ...session, state: 'idle' });
    await eventually(() => pushes.length === 4);
    expect(pushes[3]?.event).toBe('end');
    await eventually(() => !devices.get(id)?.nativePush?.activities.s1);
    bus.emit('session.updated', { ...session, state: 'idle' });

    await devices.setNativeActivity(id, 's2', null);
    bus.emit('session.created', { ...session, id: 's2', state: 'running' });
    await eventually(() => pushes.length >= 5);
    expect(pushes.at(-1)).toMatchObject({ event: 'start', deviceToken: 'b'.repeat(64) });
    expect(pushes).toHaveLength(5);
    await devices.setNativeActivity(id, 's2', 'e'.repeat(64));
    await eventually(() => pushes.length === 6);
    expect(pushes[5]).toMatchObject({ event: 'update', deviceToken: 'e'.repeat(64) });
    await devices.setNativeActivity(id, 's2', 'f'.repeat(64));
    await eventually(() => pushes.length === 7);
    expect(pushes[6]).toMatchObject({ event: 'update', deviceToken: 'f'.repeat(64) });
    const attention = { sessionId: 's2', terminalId: 't', queued: null, transcript: 'ok' as const };
    bus.emit('native.attention', { ...attention, dialog: { title: 'Private prompt', options: [] } });
    await eventually(() => pushes.length === 8);
    expect(pushes[7]?.contentState).toMatchObject({ kind: 'waiting', step: 'Questions', buttons: false });
    expect(JSON.stringify(pushes[7])).not.toContain('Private prompt');
    bus.emit('native.attention', { ...attention, dialog: null });
    await eventually(() => pushes.length === 9);
    expect(pushes[8]?.contentState.step).toBe('Working');
    notifier.dispose();
  });

  it('retries a transient end failure with the final state and a newer timestamp', async () => {
    const bus = new EventBus();
    const devices = await devicesWithPush(bus);
    const id = devices.nativePushTargets()[0]!.deviceId;
    await devices.setNotificationPreferences(
      id,
      notificationPreferencesSchema.parse({ visual: { liveProgress: true } }),
    );
    const pushes: NativeActivityPush[] = [];
    const sender = {
      sendActivity: async (_r: unknown, push: NativeActivityPush) => {
        pushes.push(push);
        return { status: pushes.length === 2 ? 503 : 200, ok: pushes.length !== 2, gone: false };
      },
    };
    const notifier = new NativeActivityNotifier({
      gather: AT_ONCE,
      bus,
      devices,
      sender: async () => sender as unknown as NativePushSender,
      connectedDeviceIds: () => new Set(),
      log,
      now: () => 1800000000000,
    });
    try {
      const session = { id: 's1', state: 'running', createdAt: new Date(0).toISOString() } as SessionSummary;
      bus.emit('session.created', session);
      await eventually(() => pushes.length === 1);
      bus.emit('session.updated', { ...session, state: 'idle' });
      await eventually(() => pushes.length === 3);
      expect(pushes[2]).toMatchObject({ event: 'end', contentState: { kind: 'finished' } });
      expect(pushes[2]!.timestamp).toBeGreaterThan(pushes[0]!.timestamp);
      await eventually(() => !devices.get(id)?.nativePush?.activities.s1);
    } finally {
      notifier.dispose();
    }
  });

  it('recovers a locked phone’s finish after a relay outage without another session event', async () => {
    const bus = new EventBus();
    const devices = await devicesWithPush(bus);
    const id = devices.nativePushTargets()[0]!.deviceId;
    const pushes: NativeActivityPush[] = [];
    let available = false;
    const sender = {
      sendActivity: async (_r: unknown, push: NativeActivityPush) => {
        pushes.push({ ...push });
        return { status: available ? 200 : 502, ok: available, gone: false };
      },
    };
    vi.useFakeTimers();
    const notifier = new NativeActivityNotifier({
      gather: AT_ONCE,
      bus,
      devices,
      sender: async () => sender as unknown as NativePushSender,
      connectedDeviceIds: () => new Set(),
      log,
    });
    try {
      const session = { id: 's1', state: 'done', inactiveAt: new Date().toISOString() } as SessionSummary;
      bus.emit('session.updated', session);
      await vi.advanceTimersByTimeAsync(5000);
      expect(pushes).toHaveLength(3);
      expect(devices.get(id)?.nativePush?.activities.s1).toBeDefined();
      bus.emit('devices.changed', devices.list());
      await vi.advanceTimersByTimeAsync(5000);
      expect(pushes).toHaveLength(3);
      available = true;
      await vi.advanceTimersByTimeAsync(120_000);
      expect(pushes).toHaveLength(4);
      const end = pushes.at(-1)!;
      expect(end).toMatchObject({ event: 'end', contentState: { kind: 'finished' } });
      expect(end.dismissalDate).toBe(end.timestamp + LINGER_S);
      expect(devices.get(id)?.nativePush?.activities.s1).toBeUndefined();
    } finally {
      notifier.dispose();
      vi.useRealTimers();
    }
  });

  it('lets a resumed session supersede a failed end immediately', async () => {
    const bus = new EventBus();
    const devices = await devicesWithPush(bus);
    const id = devices.nativePushTargets()[0]!.deviceId;
    await devices.setNotificationPreferences(
      id,
      notificationPreferencesSchema.parse({ visual: { liveProgress: true } }),
    );
    const pushes: string[] = [];
    const sender = {
      sendActivity: async (_r: unknown, push: NativeActivityPush) => {
        pushes.push(push.event);
        if (push.event === 'end') throw new Error('offline');
        return { status: 200, ok: true, gone: false };
      },
    };
    vi.useFakeTimers();
    const notifier = new NativeActivityNotifier({
      gather: AT_ONCE,
      bus,
      devices,
      sender: async () => sender as unknown as NativePushSender,
      connectedDeviceIds: () => new Set(),
      log,
    });
    try {
      bus.emit('session.updated', { id: 's1', state: 'done' } as SessionSummary);
      await vi.advanceTimersByTimeAsync(10);
      bus.emit('session.updated', { id: 's1', state: 'running' } as SessionSummary);
      await vi.advanceTimersByTimeAsync(10);
      expect(pushes).toEqual(['end', 'update']);
      await vi.advanceTimersByTimeAsync(300_000);
      expect(pushes).toEqual(['end', 'update']);
    } finally {
      notifier.dispose();
      vi.useRealTimers();
    }
  });

  it('honours followed sessions and approval lock-screen buttons', () => {
    const session = { id: 's1', state: 'running', createdAt: new Date(0).toISOString() } as SessionSummary;
    expect(pushedActivityState(session, undefined, defaults(), 0)).toBeNull();
    const followed = notificationPreferencesSchema.parse({ visual: { followedSessions: ['s1'] } });
    expect(pushedActivityState(session, undefined, followed, 0)).toMatchObject({
      kind: 'working',
      step: 'Working',
    });
    const req = {
      id: 'r',
      kind: 'shell',
      detail: {},
      options: [
        { kind: 'allow_once', id: 'allow' },
        { kind: 'reject_once', id: 'deny' },
      ],
    } as PermissionRequest;
    const locked = notificationPreferencesSchema.parse({ standard: { approvalOnLockScreen: false } });
    expect(pushedActivityState(session, req, locked, 0)).toMatchObject({ kind: 'waiting', buttons: false });
    expect(pushedActivityState(session, req, locked, 0)?.request).toBeUndefined();
    expect(pushedActivityState(session, { ...req, kind: 'question' }, defaults(), 0)).toMatchObject({
      kind: 'waiting',
      step: 'Questions',
      buttons: false,
    });
    req.options[0]!.id = 'private shell command';
    const state = pushedActivityState(session, req, defaults(), 0);
    expect(state?.buttons).toBe(false);
    expect(JSON.stringify(state)).not.toContain('private shell command');
  });

  it('drops the registration when the relay revokes its capability, so the phone registers again', async () => {
    const bus = new EventBus();
    const devices = await devicesWithPush(bus);
    const id = devices.nativePushTargets()[0]?.deviceId as string;
    await devices.setNotificationPreferences(
      id,
      notificationPreferencesSchema.parse({ visual: { runningOnLockScreen: true } }),
    );
    const sender = {
      sendActivity: async () => ({ status: 403, ok: false, gone: false, revoked: true }),
    };
    const notifier = new NativeActivityNotifier({
      gather: AT_ONCE,
      bus,
      devices,
      sender: async () => sender as unknown as NativePushSender,
      connectedDeviceIds: () => new Set(),
      log,
    });
    bus.emit('session.created', {
      id: 's1',
      repoId: 'repo',
      provider: 'claude',
      title: 'Task',
      state: 'running',
      createdAt: new Date(1_800_000_000_000).toISOString(),
    } as SessionSummary);
    await eventually(() => devices.nativePushTargets().length === 0);
    expect(devices.get(id)?.nativePush).toBeUndefined();
    notifier.dispose();
  });

  describe('Live Activity v2 push content (D121)', () => {
    const live = notificationPreferencesSchema.parse({ visual: { liveProgress: true } });
    const at = new Date(1_800_000_000_000).toISOString();
    const ses = (id: string, over: Partial<SessionSummary> = {}): SessionSummary =>
      ({
        id,
        repoId: 'repo',
        provider: 'claude',
        title: `Secret ${id}`,
        state: 'running',
        createdAt: at,
        updatedAt: at,
        ...over,
      }) as SessionSummary;

    it('carries the plan position, sub-agent counts and tool calls, but no step text or providers', () => {
      const root = ses('s1', {
        plan: { done: 2, total: 7, current: 3, step: 'Write the secret relay tests' },
        toolCount: 14,
      });
      const children = [
        ses('k1', { parentId: 's1', provider: 'codex' }),
        ses('k2', { parentId: 's1', state: 'done' }),
      ];
      const state = pushedActivityState(root, undefined, live, 0, { children });
      expect(state).toEqual({
        kind: 'working',
        step: PUSHED_STEP.working,
        startedAt: 1_800_000_000_000,
        route: '',
        host: '',
        buttons: false,
        plan: { done: 2, total: 7, current: 3 },
        agents: { working: 1, done: 1 },
        tools: 14,
      });
      expect(JSON.stringify(state)).not.toMatch(/Secret|secret|codex|claude/);
      // No plan, or all of it done: counters only.
      expect(
        pushedActivityState(ses('s1', { plan: { done: 7, total: 7, current: 0 } }), undefined, live, 0)?.plan,
      ).toBe(undefined);
    });

    it('turns a card the phone holds into a finished or failed one, and never starts one', () => {
      const ended = new Date(1_800_000_600_000).toISOString();
      const done = ses('s1', { state: 'done', inactiveAt: ended, plan: { done: 7, total: 7, current: 0 } });
      expect(pushedActivityState(done, undefined, live, 0)).toBeNull();
      expect(pushedActivityState(done, undefined, live, 0, { live: true })).toMatchObject({
        kind: 'finished',
        step: PUSHED_STEP.finished,
        endedAt: 1_800_000_600_000,
        plan: { done: 7, total: 7 },
      });
      const failed = (over: Partial<SessionSummary>) =>
        pushedActivityState(ses('s1', over), undefined, live, 0, { live: true });
      expect(failed({ state: 'error', inactiveAt: ended, statusLine: 'secret error' })).toMatchObject({
        kind: 'failed',
        step: PUSHED_STEP.failed,
        failure: 'error',
      });
      expect(failed({ state: 'login-needed', loginNeededAt: ended })).toMatchObject({ failure: 'signIn' });
      expect(
        failed({
          state: 'paused',
          usagePause: { windowId: 'w', at: ended, resetsAt: new Date(1_800_001_200_000).toISOString() },
        }),
      ).toMatchObject({ failure: 'usageLimit', resetsAt: 1_800_001_200_000 });
    });

    it('reconciles an existing token after restart and waits for the last descendant', async () => {
      const bus = new EventBus();
      const devices = await devicesWithPush(bus);
      const id = devices.nativePushTargets()[0]!.deviceId;
      await devices.setNotificationPreferences(id, live);
      const pushes: NativeActivityPush[] = [];
      const sender = {
        sendActivity: async (_r: unknown, push: NativeActivityPush) => {
          pushes.push(push);
          return { status: 200, ok: true, gone: false };
        },
      };
      const notifier = new NativeActivityNotifier({
        gather: AT_ONCE,
        bus,
        devices,
        sender: async () => sender as unknown as NativePushSender,
        connectedDeviceIds: () => new Set(),
        log,
        now: () => 1_800_000_000_000,
      });
      try {
        const leaf = ses('leaf', { parentId: 'child' });
        notifier.restore([
          ses('s1', { state: 'done' }),
          ses('child', { parentId: 's1', state: 'done' }),
          leaf,
        ]);
        await eventually(() => pushes.length === 1);
        expect(pushes[0]).toMatchObject({ event: 'update', contentState: { kind: 'working' } });
        bus.emit('session.updated', { ...leaf, state: 'done' });
        await eventually(() => pushes.length === 2);
        expect(pushes[1]).toMatchObject({
          event: 'end',
          contentState: { kind: 'finished' },
          dismissalDate: 1_800_000_000 + LINGER_S,
        });
      } finally {
        notifier.dispose();
      }
    });

    it('keeps one card per tree: a sub-agent’s approval and progress go to its root, and the end push lingers', async () => {
      const bus = new EventBus();
      const devices = await devicesWithPush(bus);
      const id = devices.nativePushTargets()[0]?.deviceId as string;
      await devices.setNotificationPreferences(id, live);
      const pushes: NativeActivityPush[] = [];
      const sender = {
        sendActivity: async (_r: unknown, push: NativeActivityPush) => {
          pushes.push(push);
          return { status: 200, ok: true, gone: false };
        },
      };
      const notifier = new NativeActivityNotifier({
        gather: AT_ONCE,
        bus,
        devices,
        sender: async () => sender as unknown as NativePushSender,
        connectedDeviceIds: () => new Set(),
        log,
        now: () => 1_800_000_000_000,
      });
      bus.emit('session.created', ses('s1'));
      await eventually(() => pushes.length === 1);
      bus.emit('session.created', ses('k1', { parentId: 's1', provider: 'codex' }));
      // The root's turn ends while its sub-agent works: the tree still works.
      bus.emit('session.updated', ses('s1', { state: 'idle' }));
      await eventually(() => pushes.length === 2);
      await new Promise((r) => setTimeout(r, 50));
      // The idle root sent nothing new: its card already said so.
      expect(pushes).toHaveLength(2);
      expect(pushes[1]).toMatchObject({
        event: 'update',
        topic: 's1',
        contentState: { kind: 'working', agents: { working: 1, done: 0 } },
      });
      bus.emit('permission.requested', {
        id: 'r1',
        sessionId: 'k1',
        title: 'Secret request',
        kind: 'shell',
        detail: {},
        options: [
          { id: 'allow', kind: 'allow_once', label: 'Allow' },
          { id: 'deny', kind: 'reject_once', label: 'Deny' },
        ],
        source: 'acp',
        createdAt: at,
      } as PermissionRequest);
      await eventually(() => pushes.length === 3);
      expect(pushes[2]).toMatchObject({
        topic: 's1',
        contentState: { kind: 'waiting', request: { id: 'r1' } },
      });
      bus.emit('permission.resolved', {
        requestId: 'r1',
        sessionId: 'k1',
        outcome: 'selected',
        optionId: 'allow',
        by: 'device',
      });
      bus.emit('session.updated', ses('k1', { parentId: 's1', state: 'done', inactiveAt: at }));
      bus.emit('session.updated', ses('s1', { state: 'done', inactiveAt: at }));
      await eventually(() => pushes.at(-1)?.event === 'end');
      expect(pushes).toHaveLength(4); // pending progress was superseded by the end
      expect(pushes.at(-1)).toMatchObject({
        contentState: { kind: 'finished' },
        dismissalDate: 1_800_000_000 + LINGER_S,
      });
      expect(pushes.every((p) => p.topic === 's1')).toBe(true);
      expect(JSON.stringify(pushes)).not.toMatch(/Secret|codex/);
      notifier.dispose();
    });

    it('fits the largest possible card in the APNs 4 KB payload', () => {
      const id = 'x'.repeat(256);
      const big = 999;
      // Every optional field at once and the longest ids the relay accepts: more than any real card holds.
      const contentState = {
        kind: 'waiting',
        step: PUSHED_STEP.waiting,
        startedAt: Number.MAX_SAFE_INTEGER,
        endedAt: Number.MAX_SAFE_INTEGER,
        route: '',
        host: '',
        buttons: true,
        plan: { done: big, total: big, current: big },
        agents: { working: big, done: big },
        tools: 1_000_000,
        failure: 'usageLimit',
        resetsAt: Number.MAX_SAFE_INTEGER,
        request: {
          id,
          title: 'Permission needed',
          allowOptionId: id,
          denyOptionId: id,
          askedAt: Number.MAX_SAFE_INTEGER,
        },
      };
      // Every field the type knows is in it.
      const fields: Array<
        keyof NativeActivityState | 'endedAt' | 'plan' | 'agents' | 'tools' | 'failure' | 'resetsAt'
      > = ['endedAt', 'plan', 'agents', 'tools', 'failure', 'resetsAt', 'request'];
      for (const field of fields) expect(contentState).toHaveProperty(field);
      // As the relay wraps it for APNs (apps/push-relay/src/index.ts apnsPayload), with start attributes.
      const payload = {
        aps: {
          timestamp: Number.MAX_SAFE_INTEGER,
          event: 'start',
          'content-state': contentState,
          'input-push-token': 1,
          alert: { title: APP_NAME, body: contentState.step },
          'attributes-type': `${APP_NAME}ActivityAttributes`,
          attributes: { key: id, sessionId: id, title: APP_NAME, repo: '', provider: '' },
          'dismissal-date': Number.MAX_SAFE_INTEGER,
        },
      };
      expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThan(4096);
    });
  });
});

describe('relay revocation (D120)', () => {
  it('falls back to legacy activity labels only on a relay schema rejection', async () => {
    const dir = await tempDir();
    const bodies: string[] = [];
    const sender = new NativePushSender({
      keys: await loadOrCreateRelayKeys(dir),
      relayUrl: () => 'https://relay.example',
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(init.body.toString()).contentState.step);
        return { status: bodies.length === 1 ? 400 : 200 };
      },
    });
    const result = await sender.sendActivity(registration, {
      version: 1,
      kind: 'activity',
      deviceToken: 'c'.repeat(64),
      registrationToken: registration.deviceToken,
      environment: 'sandbox',
      event: 'update',
      timestamp: 0,
      topic: 's1',
      contentState: { kind: 'waiting', step: 'Questions', startedAt: 0, route: '', host: '', buttons: false },
    });
    expect(result.ok).toBe(true);
    expect(bodies).toEqual(['Questions', 'An agent needs you']);
  });

  it('reports 403 as revoked, 410 as gone and a stale timestamp (401) as neither', async () => {
    const dir = await tempDir();
    let status = 403;
    const sender = new NativePushSender({
      keys: await loadOrCreateRelayKeys(dir),
      relayUrl: () => 'https://relay.example',
      fetch: async () => ({ status }),
    });
    const send = () =>
      sender.sendActivity(registration, {
        version: 1,
        kind: 'activity',
        deviceToken: 'c'.repeat(64),
        registrationToken: registration.deviceToken,
        environment: 'sandbox',
        event: 'end',
        contentState: {
          kind: 'working',
          step: 'Working',
          startedAt: 0,
          route: '',
          host: '',
          buttons: false,
        },
        timestamp: 0,
        topic: 's1',
      });
    expect(await send()).toEqual({ status: 403, ok: false, gone: false, revoked: true });
    status = 410;
    expect(await send()).toMatchObject({ gone: true, revoked: false });
    status = 401;
    expect(await send()).toMatchObject({ gone: false, revoked: false });
    await rm(dir, { recursive: true, force: true });
  });

  it('forgets a revoked alert registration', async () => {
    const bus = new EventBus();
    const dropNativePush = vi.fn();
    const devices = {
      pushTargets: () => [],
      nativePushTargets: () => [{ deviceId: 'd1', registration }],
      notificationPreferences: () => defaults(),
      dropNativePush,
    } as unknown as Devices;
    const notifier = new PushNotifier({
      gather: AT_ONCE,
      bus,
      log,
      devices,
      sender: async () => {
        throw new Error('web push must not be loaded');
      },
      nativeSender: async () =>
        ({
          sendAlert: async () => ({ status: 403, ok: false, gone: false, revoked: true }),
        }) as unknown as NativePushSender,
      repoName: () => 'repo',
      appOrigin: () => 'https://host',
      connectedDeviceIds: () => new Set(),
      sessions: () => [],
      timing: { settleMs: 0, parentMs: 0 },
    });
    bus.emit('permission.requested', {
      id: 'r1',
      sessionId: 's1',
      title: 'Run it',
      kind: 'shell',
      detail: {},
      options: [{ id: 'allow', kind: 'allow_once', label: 'Allow' }],
      source: 'acp',
      createdAt: new Date().toISOString(),
    } as PermissionRequest);
    await eventually(() => dropNativePush.mock.calls.length === 1);
    expect(dropNativePush).toHaveBeenCalledWith('d1', registration);
    notifier.dispose();
  });
});
