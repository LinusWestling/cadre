import { expect, it } from 'vitest';
import { computer } from './support/connectComputer.ts';
import { fakeRelay, memoryVault } from './support/connectRelay.ts';
import { eventually } from './support/eventually.ts';

it('comes back by itself after a restart and after the computer changed network', async () => {
  const relay = await fakeRelay();
  const vault = memoryVault();
  const c = await computer(relay, vault);
  await c.ok('connect.turnOn');
  const phone = await c.pair();
  await c.stop();
  await eventually(() => !phone.connected());
  const again = await computer(relay, vault, c.dataDir);
  await phone.dial();
  await eventually(() => phone.frames.filter((f) => f.type === 'welcome').length === 2);
  // A large reply is on its way when the address changes.
  const big = 'x'.repeat(3_000_000);
  again.router.register('session.get', () => ({ items: [big] }) as never);
  const lost = phone.send('session.get', { sessionId: 's' });
  again.changeNetwork();
  await eventually(() => !phone.connected());
  await phone.dial();
  await eventually(() => phone.frames.filter((f) => f.type === 'welcome').length === 3);
  expect(phone.frames.some((f) => f.id === lost)).toBe(false);
  expect(await phone.call('session.get', { sessionId: 's' })).toMatchObject({ ok: true });
});

it('removes a phone at once while the relay is unreachable, and tells the relay later', async () => {
  const relay = await fakeRelay();
  const c = await computer(relay);
  await c.ok('connect.turnOn');
  const phone = await c.pair();
  relay.state.down = true;
  await c.ok('devices.revoke', { deviceId: phone.deviceId });
  await eventually(() => !phone.connected());
  expect(await c.devices()).toEqual([]);
  expect(relay.routes()).toHaveLength(1);
  relay.state.down = false;
  await c.ok('connect.retry');
  await eventually(() => relay.routes().length === 0);
});

it('never dials with a grant that arrives after the phone was removed', async () => {
  const relay = await fakeRelay();
  const c = await computer(relay);
  await c.ok('connect.turnOn');
  const phone = await c.pair();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  relay.state.reply = async (operation, real) => {
    if (operation !== 'grant') return;
    await held;
    return real;
  };
  relay.cut();
  await eventually(() => relay.count('grant') >= 3);
  await c.ok('devices.revoke', { deviceId: phone.deviceId });
  release();
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(relay.sockets('desktop')).toBe(0);
});

it.each<[string, (real: { status: number; body?: unknown }) => { status: number; body?: unknown }]>([
  ['503', () => ({ status: 503 })],
  ['403', () => ({ status: 403 })],
  ['429', () => ({ status: 429 })],
  ['an endless body', () => ({ status: 200, body: { grant: 'x'.repeat(100_000) } })],
  ['text that is not JSON', () => ({ status: 200, body: '<html>' })],
  ['a grant that is no credential', (r) => ({ status: 200, body: { ...(r.body as object), grant: 'x' } })],
])('keeps the pairing and tries again after %s', async (_name, bad) => {
  const relay = await fakeRelay();
  const c = await computer(relay);
  await c.ok('connect.turnOn');
  const phone = await c.pair();
  relay.state.reply = (operation, real) => (operation === 'grant' ? bad(real) : undefined);
  relay.cut();
  await c.state({ link: 'offline', phones: 1 });
  expect(relay.sockets('desktop')).toBe(0);
  relay.state.reply = undefined;
  await c.ok('connect.retry');
  await c.state({ link: 'ready' });
  await phone.dial();
  await eventually(() => phone.connected());
});

it('removes a phone whose route is gone, and stops when the account is', async () => {
  const relay = await fakeRelay();
  const c = await computer(relay);
  await c.ok('connect.turnOn');
  await c.pair();
  const kept = await c.pair();
  const [account] = relay.accounts.values();
  account!.routes.shift();
  relay.cut();
  await c.state({ phones: 1 });
  await eventually(async () => (await c.devices()).length === 1);
  expect((await c.devices()).map((d) => d.id)).toEqual([kept.deviceId]);
  // Really back, not the socket that is about to notice the cut.
  await eventually(() => !kept.connected());
  await kept.dial();
  relay.accounts.clear();
  relay.cut();
  await c.state({ state: 'gone' });
  // One request can still be on its way. After that, silence.
  await new Promise((resolve) => setTimeout(resolve, 200));
  const asked = relay.requests.length;
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(relay.requests.length).toBe(asked);
  // The list stays until the user starts over.
  expect(await c.devices()).toHaveLength(1);
  expect(await c.ok('connect.turnOn')).toMatchObject({ state: 'on', phones: 0 });
  expect(await c.devices()).toEqual([]);
});
