import { CLOSE, type ConnectChannel, connectProtocol, PROTOCOL_VERSION } from '@aieditor/shared';
import { expect, it, vi } from 'vitest';
import type WebSocket from 'ws';
import * as jsonFile from '../src/core/jsonFile.ts';
import { Devices } from '../src/modules/remote/devices.ts';
import { registerRemote } from '../src/modules/remote/index.ts';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { ConnectSocket, startConnect } from '../src/server/connect.ts';
import { WsServer } from '../src/server/ws.ts';
import { device, TEST_TOKEN, testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { RelaySocket } from './support/relaySocket.ts';
import type { Frame } from './support/ws.ts';

it.each(['desktop', 'self'])('pairs, filters and durably revokes (%s)', async (by) => {
  const { ctx, bus, router, sessions, call: local } = await testContext();
  registerSessions(router, ctx, { newWorktree: async () => '' });
  const session = await sessions.create({
    repoId: 'r',
    cwd: ctx.config.dataDir,
    provider: 'codex',
    backend: 'codex-acp',
  });
  registerRemote(router, ctx);
  await local('devices.list');
  const devices = ctx.auth.devices as Devices;
  const server = new WsServer({
    bus,
    router,
    log: ctx.log,
    auth: ctx.auth,
    desktopToken: TEST_TOKEN,
    appInfo: () => ({}) as never,
  });
  const { channel, generateIdentity } = await connectProtocol();
  const d = await generateIdentity(),
    p = await generateIdentity();
  const frames: Frame[] = [];
  const close = vi.fn();
  const wire: Uint8Array[] = [];
  let phone: ConnectChannel;
  let socket: ConnectSocket;
  const desktop = channel({
    side: 'desktop',
    privateKey: d.privateKey,
    peer: p.id,
    write: (data) => {
      wire.push(data.slice());
      queueMicrotask(() => phone.receive(data.slice()));
    },
    ready: () => {
      socket = new ConnectSocket(p.id, desktop, { bufferedAmount: 0 });
      server.connect(socket);
    },
    message: (json) => socket.emit('message', json, false),
    close: () => socket?.disconnected(),
  });
  const code = '12345678';
  devices.startConnect(p.id, code);
  phone = channel({
    side: 'phone',
    privateKey: p.privateKey,
    peer: d.id,
    write: (data) => queueMicrotask(() => desktop.receive(data.slice())),
    ready: () =>
      phone.send(
        JSON.stringify({
          type: 'hello',
          protocol: PROTOCOL_VERSION,
          role: 'desktop',
          pairing: { code, deviceName: 'test' },
        }),
      ),
    message: (json) => frames.push(JSON.parse(json)),
    close,
  });
  let id = 0;
  const call = (method: string, params: unknown = {}) => {
    const n = ++id;
    phone.send(JSON.stringify({ type: 'req', method, params, id: n, role: 'desktop', connect: false }));
    return eventually(() => frames.find((f) => f.type === 'res' && f.id === n));
  };
  try {
    const pairing = await eventually(() => frames.find((f) => f.type === 'pairing'));
    expect(devices.list()).toHaveLength(0);
    expect(await local('pairing.list')).toMatchObject({
      ok: true,
      result: [{ words: pairing.words, connect: true }],
    });
    expect(await local('pairing.list', {}, device)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    await devices.confirm(String(pairing.pairingId), true);
    expect(await local('pairing.list')).toMatchObject({ ok: true, result: [] });
    const welcome = await eventually(() => frames.find((f) => f.type === 'welcome'));
    expect(welcome.role).toBe('device');
    expect(devices.access(String(welcome.deviceId))).toEqual({ access: 'full', locked: false });
    await devices.setAccess(String(welcome.deviceId), { access: 'limited' }, 'desktop');
    const token = String(welcome.deviceToken);
    expect(await devices.verify(token)).toBeNull();
    expect(await devices.verify(token, d.id)).toBeNull();
    expect(await devices.verify(token, p.id)).toEqual({ deviceId: welcome.deviceId });
    expect(
      await call('devices.allowNotifications', { deviceId: welcome.deviceId, allowed: true }),
    ).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(devices.notificationsAllowed(String(welcome.deviceId))).toBe(false);
    expect(await call('session.listTasks', {})).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(await call('session.close', { sessionId: session.id })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(
      await call('events.subscribe', {
        topics: ['*', 'settings.changed', 'terminal.data', 'session.item'],
        sessions: [session.id],
      }),
    ).toMatchObject({ ok: true, result: { topics: ['session.item'] } });
    const text = 'private mock text';
    const item = { kind: 'agent' as const, id: 'x', at: 'now', text };
    bus.emit('session.item', { sessionId: 'other', item, op: 'append' });
    for (let i = 1; i <= 100; i++)
      bus.emit('session.item', {
        sessionId: session.id,
        item: { ...item, text: text.repeat(i) },
        op: i === 1 ? 'append' : 'replace',
      });
    expect(await call('session.get', { sessionId: session.id, since: 'old' })).toMatchObject({
      ok: true,
      result: { cursor: 'fake' },
    });
    const updates = frames.filter((f) => f.type === 'event');
    expect(updates).toHaveLength(2);
    expect(updates[1]?.data).toMatchObject({ sessionId: session.id, item: { text: text.repeat(100) } });
    const receipt = {
      kind: 'user' as const,
      id: 'large',
      at: 'now',
      delivery: 'sent' as const,
      clientSendId: 'f'.repeat(32),
      source: 'device' as const,
    };
    bus.emit('session.item', {
      sessionId: session.id,
      op: 'append',
      item: { ...receipt, text: '"'.repeat(150_000) },
    });
    await call('session.get', { sessionId: session.id });
    const latest = frames.filter((f) => f.type === 'event').at(-1);
    expect(latest?.data).toMatchObject({ item: { ...receipt, text: '"'.repeat(150_000) } });
    // Only what cannot fit one encrypted message is replaced, and its receipt stays.
    bus.emit('session.item', {
      sessionId: session.id,
      op: 'replace',
      item: { ...receipt, text: 'x'.repeat(9_000_000) },
    });
    await call('session.get', { sessionId: session.id });
    const huge = frames.filter((f) => f.type === 'event').at(-1);
    expect(huge?.data).toMatchObject({ item: receipt });
    expect(JSON.stringify(huge).length).toBeLessThan(1024);
    const ciphertext = Buffer.concat(wire).toString();
    expect(ciphertext).not.toContain(token);
    expect(ciphertext).not.toContain(text);
    if (by === 'self') {
      expect(await call('devices.unpairSelf')).toMatchObject({ ok: true });
      await devices.close();
      await devices.load();
      expect(await devices.verify(token, p.id)).toBeNull();
    } else expect(await devices.revoke(String(welcome.deviceId))).toBe(true);
    await eventually(() => close.mock.calls.length);
    if (by === 'desktop') expect(close).toHaveBeenCalledExactlyOnceWith(CLOSE.revoked, 'revoked');
    else expect(close).toHaveBeenCalledExactlyOnceWith(CLOSE.revoked);
    expect(await devices.verify(token, p.id)).toBeNull();
    expect(server.clientCount).toBe(0);
  } finally {
    desktop.close();
    phone.close();
    server.close();
    devices.cancel();
    await devices.close();
    for (const stop of ctx.onStop) await stop();
  }
});

it('does not open a socket for missing grants or late credentials after shutdown', async () => {
  let resolve!: () => void;
  const ready = new Promise<void>((r) => {
    resolve = r;
  });
  const open = vi.fn();
  const stop = startConnect(
    {
      peer: 'late',
      privateKey: new Uint8Array([0]),
      grant: async () => {
        await ready;
        return { grant: 'late', lifetime: 3_600_000 };
      },
      renew: vi.fn(),
    },
    vi.fn(),
    open,
  );
  stop.stop();
  resolve();
  const stop2 = startConnect(
    { peer: 'late', privateKey: new Uint8Array([0]), grant: async () => null, renew: vi.fn() },
    vi.fn(),
    open,
  );
  await new Promise((resolve) => setImmediate(resolve));
  stop2.stop();
  expect(open).not.toHaveBeenCalled();
});

it.each(['active', 'backoff'])(
  'refreshes grants, rotates a healthy presence promptly and stops while %s',
  async (when) => {
    const { channel, generateIdentity } = await connectProtocol();
    const [desktop, phone] = await Promise.all([generateIdentity(), generateIdentity()]);
    let grant = 0;
    let peer: ConnectChannel | undefined;
    const credentials = vi.fn(async () => ({
      grant: `grant-${++grant}`,
      lifetime: 3_600_000,
    }));
    const accept = vi.fn();
    let raw!: RelaySocket;
    const open = vi.fn((_grant: string) => {
      raw = new RelaySocket();
      raw.deliver = (data) => peer?.receive(data);
      return raw as unknown as WebSocket;
    });
    // Pin the jitter so the backoff arithmetic is exact.
    const random = vi.spyOn(Math, 'random').mockReturnValue(1);
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    const link = startConnect(
      { privateKey: desktop.privateKey, peer: phone.id, grant: credentials, renew: vi.fn() },
      accept,
      open,
    );
    const stop = () => link.stop();
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(open).toHaveBeenCalledExactlyOnceWith('grant-1');
      const first = raw;
      first.emit('open');
      first.emit('close');
      first.emit('close');
      // A presence that never became healthy is a failure, so it backs off.
      await vi.advanceTimersByTimeAsync(999);
      expect(credentials).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      expect(open).toHaveBeenNthCalledWith(2, 'grant-2');
      raw.emit('close');
      await vi.advanceTimersByTimeAsync(1999);
      expect(credentials).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(open).toHaveBeenNthCalledWith(3, 'grant-3');
      const third = raw;
      third.emit('open');
      peer = channel({
        side: 'phone',
        privateKey: phone.privateKey,
        peer: desktop.id,
        write: (data) => queueMicrotask(() => third.emit('message', Buffer.from(data), true)),
        ready: vi.fn(),
        close: vi.fn(),
        message: vi.fn(),
      });
      await vi.waitFor(() => expect(accept).toHaveBeenCalledOnce());
      await vi.advanceTimersByTimeAsync(6000);
      third.emit('close');
      // Ordinary idle rotation reconnects promptly instead of doubling the delay.
      await vi.advanceTimersByTimeAsync(99);
      expect(credentials).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(open).toHaveBeenNthCalledWith(4, 'grant-4');
      const fourth = raw;
      fourth.emit('open');
      if (when === 'backoff') fourth.emit('close');
      stop();
      expect(fourth.terminate).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(credentials).toHaveBeenCalledTimes(4);
      expect(open).toHaveBeenCalledTimes(4);
    } finally {
      stop();
      peer?.close();
      random.mockRestore();
      vi.useRealTimers();
    }
  },
);

it('a duplicate or abandoned confirmation cannot leave a registered Connect device', async () => {
  const { ctx, bus } = await testContext();
  const devices = new Devices({
    dataDir: ctx.config.dataDir,
    bus,
    log: ctx.log,
    dropDevice: vi.fn(),
    connectedDeviceIds: () => new Set(),
    address: () => '',
  });
  try {
    const code = '12345678';
    devices.startConnect('peer', code);
    const pending = await devices.pair({
      code,
      deviceName: 'test',
      kind: 'installed-app',
      peer: { key: 'connect', connectPeer: 'peer' },
    });
    if (!pending) throw new Error('Expected pending pairing');
    const first = devices.confirm(pending.pairingId, true);
    const second = devices.confirm(pending.pairingId, true);
    pending.abandon();
    expect(await Promise.all([first, second])).toEqual([false, false]);
    expect(await pending.result).toBeNull();
    expect(devices.list()).toEqual([]);
    await devices.load();
    expect(devices.list()).toEqual([]);
  } finally {
    devices.cancel();
    await devices.close();
  }
});

it.each(['transient', 'persistent'])(
  'tracks a %s self-unpair write failure through shutdown',
  async (failure) => {
    const { ctx, router, call } = await testContext();
    registerRemote(router, ctx);
    await call('devices.list');
    const devices = ctx.auth.devices as Devices;
    const code = '12345678';
    devices.startConnect('pin', code);
    const attempt = await devices.pair({
      code,
      kind: 'installed-app',
      deviceName: 'phone',
      peer: { key: 'connect', connectPeer: 'pin' },
    });
    if (!attempt) throw new Error('Expected pairing');
    await devices.confirm(attempt.pairingId, true);
    const identity = await attempt.result;
    if (!identity) throw new Error('Expected device');
    const { deviceId, token } = identity;
    const write = vi.spyOn(jsonFile, 'writeJson').mockRejectedValueOnce(new Error('disk busy'));
    if (failure === 'persistent') write.mockRejectedValueOnce(new Error('disk full'));
    try {
      const result = call(
        'devices.unpairSelf',
        {},
        { ...device, deviceId, connect: new AbortController().signal },
      );
      expect(devices.has(deviceId)).toBe(false);
      await devices.close();
      expect(write).toHaveBeenCalledTimes(2);
      expect(await result).toMatchObject({ ok: failure === 'transient' });
      if (failure === 'persistent') {
        expect(devices.list()).toMatchObject([
          { id: deviceId, revokePending: true, notificationsAllowed: false },
        ]);
        expect(await devices.verify(token, 'pin')).toBeNull();
      } else {
        expect(devices.list()).toEqual([]);
        await devices.load();
        expect(await devices.verify(token, 'pin')).toBeNull();
      }
    } finally {
      write.mockRestore();
      for (const stop of ctx.onStop) await stop();
    }
  },
);
