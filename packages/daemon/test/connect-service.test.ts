import type { ConnectInvitation } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { computer } from './support/connectComputer.ts';
import { fakeRelay, memoryVault } from './support/connectRelay.ts';
import { eventually } from './support/eventually.ts';

it('asks our servers nothing until the user turns Connect on', async () => {
  const relay = await fakeRelay();
  const c = await computer(relay);
  expect(await c.status()).toEqual({ state: 'off', link: 'idle', needsPlan: false, phones: 0, maxPhones: 5 });
  await c.devices();
  await c.ok('connect.retry');
  expect(await c.call('connect.pair')).toMatchObject({ ok: false });
  expect(await c.call('connect.recoveryCode')).toMatchObject({ ok: false });
  expect(relay.requests).toEqual([]);
  expect(c.vault.saved).toBeNull();
});

it('keeps every secret out of events, logs, status and errors', async () => {
  const relay = await fakeRelay();
  const c = await computer(relay);
  await c.ok('connect.turnOn');
  const { qr } = await c.ok<ConnectInvitation>('connect.pair');
  const secrets = [qr.split(':').at(-1), qr.split(':').at(-2)];
  await c.ok('pairing.cancel', { connect: true });
  await c.pair();
  relay.state.reply = (_op, real) => ({ ...real, status: 500 });
  const failed = [await c.call('connect.pair'), await c.call('connect.plan')];
  const saved = JSON.parse(c.vault.saved ?? '{}');
  secrets.push(saved.account.session, saved.account.recovery, saved.phones[0].key, saved.phones[0].route);
  const seen = JSON.stringify([c.events, c.logged, failed, await c.status(), await c.devices()]);
  for (const s of secrets) expect(seen).not.toContain(s);
  expect(await c.ok('connect.recoveryCode')).toEqual({ code: saved.account.recovery });
});

it('explains a missing subscription, opens only the payment page and resumes after it', async () => {
  const relay = await fakeRelay();
  const c = await computer(relay);
  await c.ok('connect.turnOn');
  const phone = await c.pair();
  relay.state.reply = (operation) =>
    operation === 'grant'
      ? { status: 402 }
      : operation === 'plan'
        ? { status: 200, body: { access: 'inactive' } }
        : undefined;
  relay.cut();
  await c.state({ needsPlan: true, phones: 1 });
  expect(await c.ok('connect.plan')).toEqual({ access: 'inactive' });
  const choice = { plan: 'annual', currency: 'SEK' };
  expect(await c.ok('connect.checkout', choice)).toMatchObject({
    url: expect.stringMatching(/^https:\/\/pay\.rev\.cat\//),
  });
  for (const url of [
    'http://pay.rev.cat/x',
    'https://pay.rev.cat.example.com/x',
    'https://user@pay.rev.cat/x',
    'https://pay.rev.cat:444/x',
    'javascript:alert(1)',
  ]) {
    relay.state.reply = (operation) =>
      operation === 'checkout' ? { status: 200, body: { url } } : undefined;
    expect(await c.call('connect.checkout', choice)).toMatchObject({ ok: false });
  }
  relay.state.reply = (operation) =>
    operation === 'plan' ? { status: 200, body: { access: 'active', until: 1_900_000_000_000 } } : undefined;
  expect(await c.ok('connect.plan')).toEqual({ access: 'active', until: 1_900_000_000_000 });
  for (const [store, known] of [
    ['play_store', { store: 'play_store' }],
    ['a_new_store', {}],
  ] as const) {
    relay.state.reply = (operation) =>
      operation === 'plan' ? { status: 200, body: { access: 'active', store } } : undefined;
    expect(await c.ok('connect.plan')).toEqual({ access: 'active', ...known });
  }
  await c.state({ needsPlan: false, link: 'ready' });
  await phone.dial();
});

it('moves an account with the recovery code and leaves the old computer without it', async () => {
  const relay = await fakeRelay();
  const old = await computer(relay);
  await old.ok('connect.turnOn');
  await old.pair();
  const { code } = await old.ok<{ code: string }>('connect.recoveryCode');
  const fresh = await computer(relay);
  expect(await fresh.ok('connect.recover', { code })).toMatchObject({ state: 'on', phones: 0 });
  await old.state({ state: 'gone' });
  expect((await fresh.ok<{ code: string }>('connect.recoveryCode')).code).not.toBe(code);
  const other = await computer(relay);
  expect(await other.call('connect.recover', { code })).toMatchObject({
    ok: false,
    error: { message: 'This recovery code does not work.' },
  });
  expect(await other.status()).toMatchObject({ state: 'off' });
  await fresh.pair();
});

it('turning off unpairs the phones, deletes the account and retries that when offline', async () => {
  const relay = await fakeRelay();
  const c = await computer(relay);
  await c.ok('connect.turnOn');
  const phone = await c.pair();
  relay.state.down = true;
  expect(await c.ok('connect.turnOff')).toMatchObject({ state: 'off', phones: 0 });
  await eventually(() => !phone.connected());
  expect(await c.devices()).toEqual([]);
  expect(relay.accounts.size).toBe(1);
  relay.state.down = false;
  await c.ok('connect.retry');
  await eventually(() => relay.accounts.size === 0);
  await eventually(() => c.vault.saved === null);
});

it('says so when nothing can protect the account, and registers nothing', async () => {
  const relay = await fakeRelay();
  const vault = memoryVault();
  vault.locked = true;
  const c = await computer(relay, vault);
  expect(await c.status()).toMatchObject({ state: 'off' });
  expect(await c.call('connect.turnOn')).toMatchObject({ ok: false, error: { code: 'unsupported' } });
  expect(await c.status()).toMatchObject({ state: 'no-storage' });
  expect(relay.requests).toEqual([]);
  vault.locked = false;
  expect(await c.ok('connect.turnOn')).toMatchObject({ state: 'on' });
});

it('gives the new account back when it cannot be saved', async () => {
  const relay = await fakeRelay();
  const vault = memoryVault();
  vault.failWrites = true;
  const c = await computer(relay, vault);
  const r = await c.call('connect.turnOn');
  expect(r).toMatchObject({ ok: false });
  expect(JSON.stringify(r)).not.toContain('disk path');
  await eventually(() => relay.accounts.size === 0);
  expect(await c.status()).toMatchObject({ state: 'off' });
});

it('keeps a record it cannot open, and connects once it can', async () => {
  const relay = await fakeRelay();
  const vault = memoryVault();
  const c = await computer(relay, vault);
  await c.ok('connect.turnOn');
  const phone = await c.pair();
  await c.stop();
  vault.locked = true;
  const again = await computer(relay, vault, c.dataDir);
  expect(await again.status()).toMatchObject({ state: 'no-storage' });
  expect(await again.devices()).toHaveLength(1);
  vault.locked = false;
  await again.ok('connect.retry');
  await again.state({ state: 'on', link: 'ready' });
  await phone.dial();
});

it('manages the account from the desktop only', async () => {
  const relay = await fakeRelay();
  const c = await computer(relay);
  await c.ok('connect.turnOn');
  const phone = await c.pair();
  for (const method of ['status', 'turnOn', 'turnOff', 'recoveryCode', 'pair', 'retry', 'plan'])
    expect(await phone.call(`connect.${method}`)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
});

it('never deletes an account it recovered, also when it cannot be saved here', async () => {
  const relay = await fakeRelay();
  const old = await computer(relay);
  await old.ok('connect.turnOn');
  const { code } = await old.ok<{ code: string }>('connect.recoveryCode');
  const vault = memoryVault();
  const fresh = await computer(relay, vault);
  vault.failWrites = true;
  expect(await fresh.call('connect.recover', { code })).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining('Write down the new recovery code') },
  });
  expect(await fresh.status()).toMatchObject({ state: 'on' });
  expect(relay.accounts.size).toBe(1);
  const next = await fresh.ok<{ code: string }>('connect.recoveryCode');
  expect(vault.saved).toBeNull();
  vault.failWrites = false;
  await fresh.ok('connect.retry');
  expect(JSON.parse(vault.saved ?? '{}').account.recovery).toBe(next.code);
  await fresh.pair();
});

it('keeps a recovered account when the app closes in the middle of the move', async () => {
  const relay = await fakeRelay();
  const old = await computer(relay);
  await old.ok('connect.turnOn');
  const { code } = await old.ok<{ code: string }>('connect.recoveryCode');
  const vault = memoryVault();
  const fresh = await computer(relay, vault);
  const write = vault.write;
  let stopped: Promise<void> | undefined;
  vault.write = async (value) => {
    stopped ??= fresh.stop();
    await write(value);
  };
  await fresh.call('connect.recover', { code });
  await stopped;
  vault.write = write;
  expect(relay.accounts.size).toBe(1);
  const again = await computer(relay, vault, fresh.dataDir);
  expect(await again.status()).toMatchObject({ state: 'on' });
  await again.pair();
});

it('deletes the account on the relay even when turning off cannot be saved', async () => {
  const relay = await fakeRelay();
  const vault = memoryVault();
  const c = await computer(relay, vault);
  await c.ok('connect.turnOn');
  vault.failWrites = true;
  expect(await c.call('connect.turnOff')).toMatchObject({ ok: false });
  expect(await c.status()).toMatchObject({ state: 'off' });
  expect(relay.accounts.size).toBe(0);
});
