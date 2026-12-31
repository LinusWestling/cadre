import { type ConnectChannel, connectProtocol, PROTOCOL_VERSION } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { ConnectSocket } from '../src/server/connect.ts';
import { WsServer } from '../src/server/ws.ts';
import { TEST_TOKEN, testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';

const DEVICE = 'device-1';
const TOKEN = 'device-token';

interface Seen {
  topic?: string;
  type: string;
  id?: number;
  ok?: boolean;
  role?: string;
  app?: { connect?: { access: string } };
  result?: { topics?: string[] };
  error?: { code: string };
}

it('follows the stored access per request: topics, methods and the scope the phone is told', async () => {
  const { ctx, bus, router } = await testContext();
  const { channel, generateIdentity } = await connectProtocol();
  const [desktop, phoneIdentity] = await Promise.all([generateIdentity(), generateIdentity()]);
  let granted = false;
  ctx.auth.devices = {
    has: (id) => id === DEVICE,
    verify: async (token, peer) =>
      token === TOKEN && peer === phoneIdentity.id ? { deviceId: DEVICE } : null,
    pair: async () => null,
    access: (id) => ({ access: granted && id === DEVICE ? 'full' : 'limited', locked: false }),
  };
  const server = new WsServer({
    bus,
    router,
    log: ctx.log,
    auth: ctx.auth,
    desktopToken: TEST_TOKEN,
    appInfo: (role, connect) => ({
      name: 'test',
      version: '0.0.0-test',
      protocol: PROTOCOL_VERSION,
      platform: 'test',
      role,
      hostname: 'host',
      dev: false,
      ...(connect ? { connect } : {}),
    }),
  });
  const frames: Seen[] = [];
  let socket: ConnectSocket | undefined;
  let phone: ConnectChannel | undefined;
  const desktopChannel = channel({
    side: 'desktop',
    privateKey: desktop.privateKey,
    peer: phoneIdentity.id,
    write: (data) => queueMicrotask(() => phone?.receive(data.slice())),
    ready: () => {
      socket = new ConnectSocket(phoneIdentity.id, desktopChannel, { bufferedAmount: 0 });
      server.connect(socket);
    },
    message: (json) => socket?.emit('message', json, false),
    close: () => socket?.disconnected(),
  });
  phone = channel({
    side: 'phone',
    privateKey: phoneIdentity.privateKey,
    peer: desktop.id,
    write: (data) => queueMicrotask(() => desktopChannel.receive(data.slice())),
    ready: () => phone?.send(JSON.stringify({ type: 'hello', protocol: PROTOCOL_VERSION, token: TOKEN })),
    message: (json) => frames.push(JSON.parse(json) as Seen),
    close: () => {},
  });
  let id = 0;
  const call = async (method: string, params: unknown = {}) => {
    const n = ++id;
    phone?.send(JSON.stringify({ type: 'req', method, params, id: n }));
    return eventually(() => frames.find((f) => f.type === 'res' && f.id === n));
  };
  const topics = ['session.item', 'native.attention', 'settings.changed', 'terminal.data', '*'];
  try {
    const welcome = await eventually(() => frames.find((f) => f.type === 'welcome'));
    expect(welcome.role).toBe('device');
    // The phone is told what the desktop decided; it is presentation only.
    expect(welcome.app?.connect?.access).toBe('limited');

    expect(await call('events.subscribe', { topics })).toMatchObject({
      ok: true,
      result: { topics: ['session.item'] },
    });
    expect(await call('session.setMode', { sessionId: 's', mode: 'ask' })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });

    // The entitlement arrives while the same socket stays open.
    granted = true;
    expect(await call('events.subscribe', { topics })).toMatchObject({
      ok: true,
      // Everything a direct device may follow; desktop-only topics stay closed.
      result: { topics: ['session.item', 'native.attention', 'settings.changed', '*'] },
    });
    expect(await call('session.setMode', { sessionId: 's', mode: 'ask' })).toMatchObject({
      ok: false,
      error: { code: 'not_implemented' },
    });
    expect(await call('devices.allowNotifications', { deviceId: DEVICE, allowed: true })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });

    const sent = () => frames.flatMap((f) => (f.type === 'event' ? [f.topic] : []));
    bus.emit('repo.forgotten', { repoId: 'via-wildcard' });
    bus.emit('session.item', {
      sessionId: 'any',
      item: { kind: 'agent', id: 'item', at: 'now', text: 'first' },
      op: 'append',
    });
    await call('app.info');
    expect(sent()).toEqual(['repo.forgotten', 'session.item']);
    const before = sent().length;
    // Withdrawing it closes the widened scope again on the same socket.
    granted = false;
    bus.emit('settings.changed', ctx.settings.get());
    bus.emit('repo.forgotten', { repoId: 'stale-wildcard' });
    await call('app.info');
    expect(sent().slice(before)).toEqual([]);
    expect(await call('session.setMode', { sessionId: 's', mode: 'ask' })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  } finally {
    desktopChannel.close();
    phone?.close();
    server.close();
    for (const stop of ctx.onStop) await stop();
  }
});

it('answers a request too many instead of closing, and takes back a device whose phone left', async () => {
  const { ctx, bus, router } = await testContext();
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  router.register('push.status', async () => {
    await held;
    return { subscribed: false };
  });
  const revoked: string[] = [];
  let confirm: (value: { deviceId: string; token: string } | null) => void = () => {};
  ctx.auth.devices = {
    has: (id) => id === DEVICE,
    verify: async () => ({ deviceId: DEVICE }),
    pair: async () => ({
      pairingId: 'p',
      words: ['a', 'b', 'c'],
      expiresAt: new Date().toISOString(),
      result: new Promise((resolve) => {
        confirm = resolve;
      }),
      abandon() {},
    }),
    access: () => ({ access: 'full', locked: false }),
    revoke: async (id) => !!revoked.push(id),
  };
  const server = new WsServer({
    bus,
    router,
    log: ctx.log,
    auth: ctx.auth,
    desktopToken: TEST_TOKEN,
    appInfo: (role) => ({ role }) as never,
  });
  const connect = () => {
    const sent: Seen[] = [];
    const closed: unknown[] = [];
    const raw = {
      send: (json: string) => !!sent.push(JSON.parse(json)),
      close: (...args: unknown[]) => void closed.push(args),
      receive() {},
    };
    const socket = new ConnectSocket('peer', raw as unknown as ConnectChannel, { bufferedAmount: 0 });
    server.connect(socket);
    const say = (frame: object) => socket.emit('message', JSON.stringify(frame), false);
    return { sent, closed, socket, say };
  };
  const busy = connect();
  busy.say({ type: 'hello', protocol: PROTOCOL_VERSION, token: TOKEN });
  await eventually(() => busy.sent.some((f) => f.type === 'welcome'));
  for (let id = 1; id <= 40; id++) busy.say({ type: 'req', id, method: 'push.status', params: {} });
  await eventually(() => busy.sent.filter((f) => f.error?.code === 'rate_limited').length === 8);
  release();
  await eventually(() => busy.sent.filter((f) => f.type === 'res' && f.ok).length === 32);
  expect(busy.closed).toEqual([]);

  const strange = connect();
  strange.say({ type: 'hello', protocol: PROTOCOL_VERSION, pairing: { code: { toString: 1 } } });
  await eventually(() => strange.sent.some((f) => f.type === 'pairing'));
  strange.socket.disconnected();
  confirm({ deviceId: 'late', token: 't' });
  await eventually(() => revoked.length);
  expect(revoked).toEqual(['late']);
  expect(strange.sent.some((f) => f.type === 'welcome')).toBe(false);
});
