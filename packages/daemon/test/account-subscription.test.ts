import { type AccountStatus, type AccountSubscription, DESKTOP_ONLY_TOPICS } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { readProof, readSubscription } from '../src/modules/account/subscriptionApi.ts';
import { callPort } from './support/accountService.ts';
import { device } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import {
  alice,
  DAY,
  fakeRoom,
  HOUR,
  MINUTE,
  madeUpTime,
  settled,
  signedIn,
  soldComputer,
  soldService,
  told,
  yearly,
} from './support/soldService.ts';

const see = (c: Awaited<ReturnType<typeof soldComputer>>) =>
  c.ok<AccountSubscription | null>('account.subscription');

describe('while nothing is sold', () => {
  it('says nothing, asks nothing more than before and keeps no file', async () => {
    const time = madeUpTime();
    const service = soldService();
    service.selling = false;
    service.subs.set(alice.user, [yearly()]);
    const room = fakeRoom();
    room.pair('anna', { installation: told('a') });
    const c = await soldComputer(service, { room });
    await c.start();
    expect(service.requests).toEqual([]);
    await c.open();
    await c.changed();
    await c.changed('connect.changed');
    await time.pass(2 * DAY, HOUR);
    expect(await see(c)).toBeNull();
    expect(service.requests.map(({ path }) => path)).toEqual(['/accounts.json']);
    expect(room.brought).toEqual([]);
    const { readdir } = await import('node:fs/promises');
    expect(await readdir(c.dataDir)).toEqual(['account.json']);
  });

  it('believes the service when it knows nothing of it, whatever the list said', async () => {
    madeUpTime();
    const service = soldService();
    const c = await soldComputer(service);
    service.reply = (path, _, real) =>
      path === '/subscription' ? { status: 404, body: { error: 'route' } } : real();
    await c.open();
    expect(await see(c)).toBeNull();
    expect(await c.ok('account.status')).toMatchObject({ state: 'in' });
  });
});

describe('what the window sees', () => {
  it('is what the service said, without anything that names the account', async () => {
    madeUpTime();
    const service = soldService();
    service.subs.set(alice.user, [
      yearly({ id: 'GPA.1234-5678 any text', store: 'google', state: 'trial', until: 1_805_000_000_000 }),
    ]);
    const c = await soldComputer(service);
    await c.open();
    await c.ok('account.devices.add', {});
    const now = await see(c);
    expect(now).toMatchObject({
      state: 'trial',
      subscriptions: [{ store: 'google', plan: 'yearly', renews: true, until: 1_805_000_000_000 }],
      place: true,
      silent: false,
      subscribing: false,
    });
    expect(now!.until).toBeGreaterThan(Date.now());
    expect(JSON.stringify([now, c.events, await c.ok('account.status')])).not.toContain(alice.user);
  });

  it('is not for a phone, with full access either', async () => {
    const c = await soldComputer(soldService());
    for (const method of ['account.subscription', 'account.subscribe', 'account.devices.add'])
      expect(await c.call(method, {}, device)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(DESKTOP_ONLY_TOPICS.has('account.changed')).toBe(true);
  });

  it('asks again at most once an hour when somebody looks, and at once when they come back', async () => {
    const time = madeUpTime();
    const service = soldService();
    const c = await soldComputer(service);
    for (let i = 0; i < 3; i++) await c.open();
    expect(service.bodies('/subscription')).toEqual([{ fresh: '0' }]);
    await c.ok('account.subscription.check');
    expect(service.bodies('/subscription').at(-1)).toEqual({ fresh: '1' });
    await time.pass(HOUR + MINUTE, 10 * MINUTE);
    expect(service.asked('/subscription')).toBe(2);
    await c.open();
    expect(service.asked('/subscription')).toBe(3);
  });

  it('keeps what was known when nobody answers, and never calls it over', async () => {
    const time = madeUpTime();
    const service = soldService();
    service.subs.set(alice.user, [yearly()]);
    const c = await soldComputer(service);
    await c.open();
    await c.ok('account.devices.add', {});
    for (const said of ['lost', { status: 503, body: { error: 'unavailable' } }, { status: 502 }] as const) {
      service.reply = () => said;
      await c.ok('account.subscription.check');
      expect(await see(c)).toMatchObject({ state: 'active', place: true, silent: true });
      expect((await see(c))!.until).not.toBeNull();
    }
    service.reply = undefined;
    await c.ok('account.subscription.check');
    expect(await see(c)).toMatchObject({ silent: false });
    await time.pass(MINUTE);
  });

  it('hears that it ended, and that it began elsewhere', async () => {
    const time = madeUpTime();
    const service = soldService();
    service.subs.set(alice.user, [yearly()]);
    const c = await soldComputer(service);
    await c.open();
    await c.ok('account.devices.add', {});
    service.subs.delete(alice.user);
    await time.pass(21 * HOUR, 5 * MINUTE);
    expect(await see(c)).toMatchObject({ state: 'none', place: null });
    c.room.needs = true;
    service.subs.set(alice.user, [yearly({ store: 'apple' })]);
    await c.changed('connect.changed');
    await time.pass(HOUR + MINUTE, 5 * MINUTE);
    expect(await see(c)).toMatchObject({ state: 'active', place: true });
  });
});

it('lets no answer from before take back what is newer', async () => {
  madeUpTime();
  const service = soldService();
  const c = await soldComputer(service);
  let go = () => {};
  service.reply = async (path, body, real) => {
    const said = real();
    if (path === '/subscription' && body.fresh === '0')
      await new Promise<void>((resolve) => {
        go = resolve;
      });
    return said;
  };
  await c.open();
  service.subs.set(alice.user, [yearly()]);
  await c.ok('account.subscribe');
  await c.ok('account.subscription.check');
  expect(await see(c)).toMatchObject({ state: 'active', place: true });
  // It says that nothing is paid, and that there are no devices.
  go();
  await settled();
  expect(await see(c)).toMatchObject({ state: 'active', place: true, devices: [{ here: true }] });
});

describe('an ordinary sign-in', () => {
  const signIn = async (service: ReturnType<typeof soldService>) => {
    const c = await soldComputer(service, { who: null });
    await c.open();
    const { url } = await c.ok<{ url: string }>('account.signIn');
    const login = new URL(url).searchParams;
    service.reply = (path, _, real) =>
      path === '/token' ? { status: 200, body: { ...alice, session: 'a'.repeat(80) } } : real();
    const body = `code=${'c'.repeat(80)}&state=${login.get('state')}`;
    await callPort(Number(new URL(login.get('redirect')!).port), { body });
    await eventually(async () => (await c.ok<AccountStatus>('account.status')).state === 'in', {
      what: 'the sign-in',
    });
    return c;
  };

  it('looks once what there is, and adds nobody', async () => {
    const service = soldService();
    service.subs.set(alice.user, [yearly()]);
    const c = await signIn(service);
    expect(await see(c)).toMatchObject({ state: 'active', place: false });
    expect(service.asked('/subscription')).toBe(1);
  });

  it('asks nothing more while nothing is sold', async () => {
    const service = soldService();
    service.selling = false;
    await signIn(service);
    expect(service.requests.map(({ path }) => path)).toEqual(['/accounts.json', '/token']);
  });
});

describe('subscribing', () => {
  it('opens the page for the account that this computer has, and is noticed without asking meanwhile', async () => {
    const time = madeUpTime();
    const service = soldService();
    const c = await soldComputer(service);
    await c.open();
    const { url } = await c.ok<{ url: string }>('account.subscribe');
    expect(url).toBe('https://account.example.test/subscribe#QTdCP47r');
    expect(await see(c)).toMatchObject({ state: 'none', subscribing: true });
    const requests = service.requests.length;
    await time.pass(50 * MINUTE);
    expect(service.requests).toHaveLength(requests);
    // Came back without having paid.
    await c.ok('account.subscription.check');
    expect(await see(c)).toMatchObject({ state: 'none', subscribing: true });
    service.subs.set(alice.user, [yearly()]);
    await c.ok('account.subscription.check');
    expect(await see(c)).toMatchObject({ state: 'active', subscribing: false, place: true });
    expect(c.room.brought).toHaveLength(1);
  });

  it('goes on when the service has no clear answer right after the payment', async () => {
    const time = madeUpTime();
    const service = soldService();
    const c = await soldComputer(service);
    await c.open();
    await c.ok('account.subscribe');
    service.subs.set(alice.user, [yearly()]);
    service.reply = (path, _, real) =>
      path === '/proof' ? { status: 503, body: { error: 'unavailable' } } : real();
    await c.ok('account.subscription.check');
    expect(await see(c)).toMatchObject({ state: 'active', silent: true });
    service.reply = undefined;
    await time.pass(2 * MINUTE);
    expect(await see(c)).toMatchObject({ state: 'active', silent: false, place: true });
  });

  it('is over with Cancel: what is bought later adds nothing here by itself', async () => {
    madeUpTime();
    const service = soldService();
    const c = await soldComputer(service);
    await c.open();
    await c.ok('account.subscribe');
    await c.ok('account.subscribe.cancel');
    expect(await see(c)).toMatchObject({ subscribing: false });
    service.subs.set(alice.user, [yearly()]);
    await c.ok('account.subscription.check');
    expect(await see(c)).toMatchObject({ state: 'active', place: false });
  });

  it('needs somebody who is signed in, and a browser for everybody else', async () => {
    madeUpTime();
    const c = await soldComputer(soldService(), { who: null });
    await c.open();
    expect(await see(c)).toMatchObject({ state: 'out', devices: [], place: null });
    await expect(c.ok('account.subscribe')).rejects.toThrow('Sign in first');
    const { url } = await c.ok<{ url: string }>('account.signIn', { to: 'subscribe' });
    const page = new URL(url);
    expect(page.pathname).toBe('/subscribe');
    expect([...page.searchParams.keys()]).toEqual(['client', 'system', 'redirect', 'challenge', 'state']);
    const other = await c.ok<{ url: string }>('account.signIn', { to: 'connect' });
    expect(new URL(other.url).pathname).toBe('/login');
  });
});

describe('the end of a sign-in', () => {
  it('stops everything, and the next refusal of the service signs out', async () => {
    const time = madeUpTime();
    const service = soldService();
    service.subs.set(alice.user, [yearly()]);
    const c = await soldComputer(service);
    await c.open();
    await c.ok('account.devices.add', {});
    // Somebody deleted the account on the website.
    service.reply = (path, _, real) =>
      path === '/accounts.json' ? real() : { status: 401, body: { error: 'session' } };
    await time.pass(21 * HOUR, 5 * MINUTE);
    expect(await c.ok('account.status')).toMatchObject({ state: 'out', why: 'ended' });
    expect(await see(c)).toMatchObject({ state: 'out', until: null });
    const requests = service.requests.length;
    await time.pass(2 * DAY, HOUR);
    expect(service.requests).toHaveLength(requests);
  });

  it('drops an answer about somebody who has signed out meanwhile', async () => {
    madeUpTime();
    const service = soldService();
    service.subs.set(alice.user, [yearly()]);
    const c = await soldComputer(service);
    await c.open();
    let go = () => {};
    service.reply = async (path, _, real) => {
      if (path === '/proof')
        await new Promise<void>((resolve) => {
          go = resolve;
        });
      return real();
    };
    const adding = c.call('account.devices.add', {});
    await settled();
    const { number } = await c.ok<AccountStatus & { number: number }>('account.status');
    await c.ok('account.signOut', { number });
    go();
    await adding;
    await settled();
    expect(c.room.brought).toEqual([]);
    expect(await see(c)).toMatchObject({ state: 'out' });
  });

  it('asks for the account ID once where an earlier version kept none', async () => {
    madeUpTime();
    const service = soldService();
    service.subs.set(alice.user, [yearly()]);
    const c = await soldComputer(service, { who: null });
    await signedIn(c.dataDir, c.vault, alice, { id: false });
    for (let i = 0; i < 2; i++) await c.open();
    expect(service.asked('/account')).toBe(1);
    expect(await see(c)).toMatchObject({ state: 'active' });
  });
});

describe('answers', () => {
  const json = 'application/json';
  const ok = (body: unknown) => ({ status: 200, type: json, body });
  const view = { state: 'none', subs: [], missing: [], paying: null, buy: true, trial: true, devices: [] };
  it('reads a view with more in it than it knows, and both forms of a payment under way', () => {
    expect(readSubscription(ok({ ...view, more: 1 }))).toMatchObject({ state: 'none', paying: null });
    expect(readSubscription(ok({ ...view, paying: 'open' }))).toMatchObject({ paying: 'open' });
    const paying = { is: 'processing', plan: 'yearly', trial: true };
    expect(readSubscription(ok({ ...view, paying }))).toMatchObject({ paying: 'processing' });
    const strange = { id: 'x'.repeat(43), system: 'watch', added: 2, seen: 2 };
    expect(readSubscription(ok({ ...view, devices: [strange] }))).toMatchObject({
      devices: [{ system: null, added: 2 * DAY }],
    });
  });

  it.each([
    [{ status: 401, type: json, body: { error: 'session' } }, 'session'],
    [{ status: 404, type: json, body: { error: 'route' } }, 'route'],
    [{ status: 409, type: json, body: { error: 'unpaid' } }, 'unpaid'],
    [{ status: 409, type: json, body: { error: 'places' } }, 'places'],
    [{ status: 503, type: json, body: { error: 'unavailable' } }, 'later'],
    [{ status: 409, type: json, body: { error: 'busy' } }, 'later'],
    [{ status: 503, type: json, body: { error: 'unpaid' } }, 'later'],
    // A hotel, a proxy and a broken line say nothing about what is paid.
    [{ status: 404, type: 'text/html', body: null }, 'lost'],
    [{ status: 409, type: 'text/html', body: { error: 'unpaid' } }, 'lost'],
    [{ status: 502, type: json, body: {} }, 'lost'],
    [{ status: 200, type: json, body: { error: 'unpaid' } }, 'lost'],
    [{ status: 0, type: null, body: null }, 'lost'],
  ])('%j means %s', (answer, no) => {
    expect(readProof(answer)).toBe(no);
    expect(readSubscription(answer)).toBe(no);
  });
});
