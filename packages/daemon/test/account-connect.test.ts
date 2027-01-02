import path from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { registerAccount } from '../src/modules/account/index.ts';
import { fakeVault } from './support/accountVault.ts';
import { computer } from './support/connectComputer.ts';
import { fakeRelay, memoryVault } from './support/connectRelay.ts';
import { device } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { alice, signedIn, soldService, told, yearly } from './support/soldService.ts';
import { tempDir } from './support/tmp.ts';

/** The real Connect module and a phone on loopback, with the account beside it as in the app. */
async function together() {
  const relay = await fakeRelay();
  const service = soldService();
  const dataDir = path.join(await tempDir(), 'Cadre');
  const vault = fakeVault();
  await signedIn(dataDir, vault, alice);
  const c = await computer(relay, memoryVault(), dataDir, ({ router, ctx }, room) => {
    const origin = 'https://account.example.test';
    onTestFinished(registerAccount(router, ctx, { vault, origin, fetch: service.fetch }, room));
  });
  /** Connect lets so many phones through, and everything that led there is over. */
  const through = (phones: number) =>
    eventually(
      async () => {
        const proof = [...relay.accounts.values()][0]?.proof;
        const last = service.bodies('/proof').length;
        if (proof?.routes.length !== phones) return false;
        await new Promise((done) => setTimeout(done, 50));
        return last === service.bodies('/proof').length && proof;
      },
      { what: `a proof for ${phones} phones` },
    );
  return { relay, service, c, through };
}

it('lets the phones through with a proof, and says whose subscription is missing before', async () => {
  const { relay, service, c } = await together();
  await c.ok('connect.turnOn');
  await c.pair();
  await c.state({ link: 'ready', needsPlan: false });
  // Connect is no longer free.
  relay.state.account = true;
  relay.cut();
  await c.state({ link: 'offline', needsPlan: true, needs: 'account' });
  expect(await c.ok('connect.plan')).toEqual({ access: 'unavailable', needs: 'account' });
  // Nobody opened Settings: Connect said that it needs something, and nobody has paid.
  await eventually(() => service.asked('/proof') > 0, { what: 'a question' });

  await c.ok('account.subscribe');
  service.subs.set(alice.user, [yearly()]);
  await c.ok('account.subscription.check');
  const on = await c.state({ link: 'ready', needsPlan: false });
  expect(on).not.toHaveProperty('needs');
  expect(relay.count('entitle')).toBe(1);
  expect(service.places.get(alice.user)).toHaveLength(2);
});

it('goes on after a phone told its name, and a removed phone takes its place with it', async () => {
  const { service, c, through } = await together();
  await c.ok('connect.turnOn');
  await c.pair();
  service.subs.set(alice.user, [yearly()]);
  await c.ok('account.refresh');
  await c.ok('account.subscribe');
  await c.ok('account.subscription.check');
  const first = await through(1);
  const [phone] = await c.devices();
  const caller = { ...device, deviceId: phone!.id, connectScope: () => 'limited' as const };
  const identify = (value = told('a')) =>
    c.call('devices.identify', value, { ...caller, connect: new AbortController().signal });
  expect(await identify()).toMatchObject({ ok: true });
  await eventually(async () => (await through(1)).n > first.n, { what: 'the second proof' });
  // It says so with every connection. Only the first time changes something.
  const asked = service.asked('/proof');
  expect(await identify()).toMatchObject({ ok: true });
  expect(await identify({ ...told('a'), value: 'short' })).toMatchObject({ ok: false });
  expect(await c.call('devices.identify', told('a'))).toMatchObject({ ok: false });
  expect(service.asked('/proof')).toBe(asked);
  expect(service.places.get(alice.user)).toHaveLength(2);

  await c.ok('devices.revoke', { deviceId: phone!.id });
  await through(0);
});

it('does not ask for a subscription because one phone has no place', async () => {
  const { relay, service, c, through } = await together();
  await c.ok('connect.turnOn');
  await c.pair();
  service.subs.set(alice.user, [yearly()]);
  await c.ok('account.refresh');
  await c.ok('account.subscribe');
  await c.ok('account.subscription.check');
  await through(1);
  relay.state.account = true;
  relay.state.firstHour = false;
  const [phone] = await c.devices();
  const places = service.places.get(alice.user)!;
  await c.ok('account.devices.remove', { id: places[1]!.id });
  await through(0);
  relay.cut();
  await c.state({ link: 'offline' });
  await eventually(() => relay.count('plan') > 0, { what: 'a look at why' });
  expect(await c.status()).toMatchObject({ needsPlan: false });
  expect(await c.ok('account.subscription')).toMatchObject({
    place: true,
    waiting: [{ deviceId: phone!.id, old: true }],
  });
  // It gets through as soon as it has a place again.
  await c.ok('account.devices.add', { deviceId: phone!.id });
  await c.state({ link: 'ready' });
});
