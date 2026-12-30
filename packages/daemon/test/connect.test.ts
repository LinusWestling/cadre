import { CLOSE, type ConnectChannel, connectProtocol, PROTOCOL_VERSION } from '@aieditor/shared';
import { expect, it, vi } from 'vitest';
import { Devices } from '../src/modules/remote/devices.ts';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { ConnectSocket, startConnect } from '../src/server/connect.ts';
import { WsServer } from '../src/server/ws.ts';
import { TEST_TOKEN, testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import type { Frame } from './support/ws.ts';

it('pairs only on desktop confirmation, scopes the token, filters live updates and stops on revoke', async () => {
  const { ctx, bus, router, sessions } = await testContext();
  registerSessions(router, ctx, { newWorktree: async () => '' });
  const session = await sessions.create({
    repoId: 'r',
    cwd: ctx.config.dataDir,
    provider: 'codex',
    backend: 'codex-acp',
  });
  const devices = new Devices({
    dataDir: ctx.config.dataDir,
    bus,
    log: ctx.log,
    dropDevice: (id) => ctx.auth.dropDevice(id),
    connectedDeviceIds: () => ctx.auth.connectedDeviceIds(),
    installBase: () => '',
  });
  ctx.auth.devices = devices;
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
      socket = new ConnectSocket(p.id, desktop, { bufferedAmount: 0 }, false);
      server.connect(socket);
    },
    message: (json) => socket.emit('message', json, false),
    close: () => socket?.disconnected(),
  });
  const { code } = devices.start();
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
    expect(devices.pendingList()[0]?.words).toEqual(pairing.words);
    await devices.confirm(String(pairing.pairingId), true);
    const welcome = await eventually(() => frames.find((f) => f.type === 'welcome'));
    expect(welcome.role).toBe('device');
    const token = String(welcome.deviceToken);
    expect(await devices.verify(token)).toBeNull();
    expect(await devices.verify(token, d.id)).toBeNull();
    expect(await devices.verify(token, p.id)).toEqual({ deviceId: welcome.deviceId });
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
    const ciphertext = Buffer.concat(wire).toString();
    expect(ciphertext).not.toContain(token);
    expect(ciphertext).not.toContain(text);
    expect(await devices.revoke(String(welcome.deviceId))).toBe(true);
    await eventually(() => close.mock.calls.length);
    expect(close).toHaveBeenCalledWith(CLOSE.revoked);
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
      credentials: async () => {
        await ready;
        return { grant: 'late', peer: 'late', privateKey: new Uint8Array([0]) };
      },
    },
    vi.fn(),
    open,
  );
  stop();
  resolve();
  const stop2 = startConnect({ credentials: async () => null }, vi.fn(), open);
  await new Promise((resolve) => setImmediate(resolve));
  stop2();
  expect(open).not.toHaveBeenCalled();
});

it('a duplicate or abandoned confirmation cannot leave a registered Connect device', async () => {
  const { ctx, bus } = await testContext();
  const devices = new Devices({
    dataDir: ctx.config.dataDir,
    bus,
    log: ctx.log,
    dropDevice: vi.fn(),
    connectedDeviceIds: () => new Set(),
    installBase: () => '',
  });
  try {
    const { code } = devices.start();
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
