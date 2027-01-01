import type { ConnectInvitation } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { computer } from './support/connectComputer.ts';
import { fakeRelay, memoryVault, testPhone } from './support/connectRelay.ts';
import { eventually } from './support/eventually.ts';

it('pairs two phones with one QR each, and losing one never disturbs the other', async () => {
  const relay = await fakeRelay();
  const c = await computer(relay);
  expect(await c.ok('connect.turnOn')).toMatchObject({ state: 'on', phones: 0 });
  const first = await c.pair();
  const second = await c.pair();
  expect(await c.state({ link: 'ready' })).toMatchObject({ phones: 2 });
  expect(await c.devices()).toMatchObject([
    { connected: true, connect: { access: 'full', locked: false } },
    { connected: true, connect: { access: 'full', locked: false } },
  ]);
  const welcomes = second.frames.filter((f) => f.type === 'welcome').length;
  await c.ok('devices.revoke', { deviceId: first.deviceId });
  await eventually(() => first.closes.length);
  expect(first.closes[0]?.[0]).toBe(4410);
  await expect(first.dial()).rejects.toThrow('410');
  expect(await second.call('app.info')).toMatchObject({ type: 'res' });
  expect(second.connected()).toBe(true);
  expect(second.frames.filter((f) => f.type === 'welcome')).toHaveLength(welcomes);
  expect(relay.routes()).toHaveLength(1);
  expect(await c.status()).toMatchObject({ phones: 1 });
});

it('goes on with the same code when the subscription is bought on the phone in the middle of pairing', async () => {
  const relay = await fakeRelay();
  const c = await computer(relay);
  await c.ok('connect.turnOn');
  const { qr } = await c.ok<ConnectInvitation>('connect.pair');
  const phone = await testPhone(relay, qr);
  relay.state.reply = (operation) => (operation === 'grant' ? { status: 402 } : undefined);
  await phone.join();
  await c.state({ pairing: 'joined', needsPlan: true });
  // Nobody touches the computer: it finds the purchase by itself, while the code still works.
  relay.state.reply = undefined;
  await c.state({ pairing: 'joined', needsPlan: false });
  await phone.dial();
  await phone.next('pairing');
  expect(relay.routes()).toHaveLength(1);
});

it.each(['another phone', 'a wrong proof'])('stops when the relay hands over %s', async (kind) => {
  const relay = await fakeRelay();
  const c = await computer(relay);
  await c.ok('connect.turnOn');
  const { qr } = await c.ok<ConnectInvitation>('connect.pair');
  const phone = await testPhone(relay, qr);
  const stranger = await testPhone(relay, qr);
  relay.state.reply = (operation, real) => {
    const body = real.body as { peer?: string; mac?: string };
    if (operation !== 'route' || !body.peer) return;
    return {
      status: 200,
      body:
        kind === 'another phone' ? { ...body, peer: stranger.identity.id } : { ...body, mac: 'A'.repeat(43) },
    };
  };
  await phone.join();
  await c.state({ pairing: 'tampered' });
  expect(await c.status()).toMatchObject({ phones: 0 });
  await eventually(() => relay.routes().length === 0);
  expect(relay.count('confirm')).toBe(0);
  expect(JSON.parse(c.vault.saved ?? '{}').phones).toEqual([]);
  expect(await c.devices()).toEqual([]);
});

it('takes the first phone only: a second scan is refused and a later swap changes nothing', async () => {
  const relay = await fakeRelay();
  const c = await computer(relay);
  await c.ok('connect.turnOn');
  const { qr } = await c.ok<ConnectInvitation>('connect.pair');
  const phone = await testPhone(relay, qr);
  const other = await testPhone(relay, qr);
  await phone.join();
  expect((await phone.join()).status).toBe(200); // a lost reply can be repeated
  expect((await other.join()).status).toBe(409);
  await c.state({ pairing: 'joined' });
  const asked = relay.count('route');
  relay.state.reply = (operation) =>
    operation === 'route'
      ? { status: 200, body: { peer: other.identity.id, mac: 'A'.repeat(43) } }
      : undefined;
  await phone.dial();
  await phone.next('pairing');
  expect(relay.count('route')).toBe(asked);
  // The phone that only knows the code cannot use it: the code belongs to the pinned peer.
  expect(
    await c.ctx.auth.devices.pair({
      code: phone.code,
      deviceName: 'x',
      kind: 'installed-app',
      peer: { key: 'x', connectPeer: other.identity.id },
    }),
  ).toBeNull();
});

it('forgets a phone whose words do not match', async () => {
  const relay = await fakeRelay();
  const c = await computer(relay);
  await c.ok('connect.turnOn');
  const { qr } = await c.ok<ConnectInvitation>('connect.pair');
  const phone = await testPhone(relay, qr);
  await phone.join();
  await phone.dial();
  const { pairingId } = await phone.next('pairing');
  await c.ok('pairing.confirm', { pairingId, accept: false });
  await eventually(() => relay.routes().length === 0);
  expect(await c.devices()).toEqual([]);
  expect((await c.status()).pairing).toBeUndefined();
});

it('lets the phone say hello again when its connection drops while the words are shown', async () => {
  const relay = await fakeRelay();
  const c = await computer(relay);
  await c.ok('connect.turnOn');
  const { qr } = await c.ok<ConnectInvitation>('connect.pair');
  const phone = await testPhone(relay, qr);
  await phone.join();
  await phone.dial();
  await phone.next('pairing');
  const seen = phone.frames.length;
  relay.cut();
  await eventually(() => !phone.connected());
  await phone.dial();
  const { pairingId } = await phone.next('pairing', seen);
  await c.ok('pairing.confirm', { pairingId, accept: true });
  await phone.next('welcome');
  expect(await c.status()).toMatchObject({ phones: 1 });
});

it('drops a half-finished pairing after a shutdown in the middle of it', async () => {
  const relay = await fakeRelay();
  const vault = memoryVault();
  const c = await computer(relay, vault);
  await c.ok('connect.turnOn');
  const { qr } = await c.ok<ConnectInvitation>('connect.pair');
  const phone = await testPhone(relay, qr);
  await phone.join();
  await phone.dial();
  await phone.next('pairing');
  await c.stop();
  await eventually(() => !phone.connected());
  expect(JSON.parse(vault.saved ?? '{}').phones).toHaveLength(1);
  const again = await computer(relay, vault, c.dataDir);
  expect(await again.status()).toMatchObject({ state: 'on', phones: 0 });
  await eventually(() => relay.routes().length === 0);
  expect(await again.devices()).toEqual([]);
});

it('shows a QR for its full ten minutes on a computer whose clock is wrong', async () => {
  const relay = await fakeRelay();
  const c = await computer(relay);
  await c.ok('connect.turnOn');
  // As a relay answers whose clock is nine minutes behind this one.
  relay.state.reply = (operation, real) =>
    operation === 'invite'
      ? { status: 200, body: { ...(real.body as object), expiresAt: Date.now() + 60_000 } }
      : undefined;
  const { expiresAt } = await c.ok<ConnectInvitation>('connect.pair');
  expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(9.5 * 60_000);
});
