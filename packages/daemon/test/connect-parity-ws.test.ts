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

it('follows the desktop entitlement per request: topics, methods and the scope the phone is told', async () => {
  const { ctx, bus, router } = await testContext();
  const { channel, generateIdentity } = await connectProtocol();
  const [desktop, phoneIdentity] = await Promise.all([generateIdentity(), generateIdentity()]);
  let granted = false;
  ctx.auth.devices = {
    has: (id) => id === DEVICE,
    verify: async (token, peer) =>
      token === TOKEN && peer === phoneIdentity.id ? { deviceId: DEVICE } : null,
    pair: async () => null,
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
      ...(connect ? { connect: { access: connect, locked: false } } : {}),
    }),
    entitlements: { scope: (id) => (granted && id === DEVICE ? 'full' : 'limited') },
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
