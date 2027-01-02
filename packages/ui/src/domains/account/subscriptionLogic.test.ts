import { type AccountStatus, type AccountSubscription, APP_NAME } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { added, bought, on, subscription, threeDevices } from '../../../test/support/subscription.ts';
import {
  accountRows,
  connectRows,
  deviceRows,
  mustReplace,
  newPhone,
  pairStep,
  signOutCosts,
} from './subscriptionLogic.ts';

const now = on(6);
/** Title, hint and buttons, as somebody reads them. */
const read = (rows: ReturnType<typeof accountRows>) =>
  rows.map(({ title, hint, buttons }) => [title, hint, buttons.map(({ label }) => label).join(' ')]);
const account = (sub: Partial<AccountSubscription>) => read(accountRows(subscription(sub), now));
const active = (over: Partial<AccountSubscription> = {}) =>
  subscription({ state: 'active', subscriptions: [bought()], place: true, devices: threeDevices, ...over });
const needed = { state: 'on', needs: 'account' } as const;
const connect = (sub: AccountSubscription | null, status = needed as Parameters<typeof connectRows>[1]) =>
  read(connectRows(sub, status, undefined));

describe('Settings → Account', () => {
  it('says what is paid, until when, and where it is changed', () => {
    const one = (over: Parameters<typeof bought>[0]) =>
      account({ state: bought(over).state, subscriptions: [bought(over)] });
    expect(one({ state: 'trial', until: on(16) })).toEqual([
      ['Yearly', 'Free until 16 January, then it renews.', 'Manage'],
    ]);
    expect(one({})).toEqual([['Yearly', 'Renews on 16 January 2028.', 'Manage']]);
    expect(one({ state: 'cancelled', renews: false, until: on(16) })).toEqual([
      ['Cancelled', 'Works until 16 January. Nothing more is charged.', 'Manage'],
    ]);
    expect(one({ state: 'grace', until: on(30) })).toEqual([
      ['Payment failed', 'Connect works until 30 January.', 'Update card'],
    ]);
    expect(one({ store: 'apple' })).toEqual([
      ['Yearly', 'Renews on 16 January 2028. Bought in the App Store.', 'Open the App Store'],
    ]);
    expect(one({ store: 'google', plan: 'monthly', until: null })).toEqual([
      ['Monthly', 'Renews automatically. Bought in Google Play.', 'Open Google Play'],
    ]);
  });

  it('warns whoever pays twice, and not whoever has cancelled one of them', () => {
    const web = bought();
    const apple = bought({ id: 'any text', store: 'apple', plan: 'monthly', until: on(2, 1) });
    expect(account({ state: 'active', subscriptions: [web, apple] })).toEqual([
      ['You’re paying twice', 'Cancel one of them.', ''],
      ['Website', 'Yearly. Renews on 16 January 2028.', 'Cancel'],
      ['App Store', 'Monthly. Renews on 2 February.', 'Open the App Store'],
    ]);
    for (const other of [{ state: 'cancelled', renews: false } as const, { state: 'failed' } as const])
      expect(account({ state: 'active', subscriptions: [web, { ...apple, ...other }] })).toHaveLength(1);
  });

  it('offers a subscription only where the service said that there is none', () => {
    expect(account({ state: 'none' })).toEqual([
      [
        'No subscription in this account',
        'Bought it with another login? Sign in with that one.',
        'Switch account Subscribe',
      ],
    ]);
    for (const state of ['unread', 'unknown', 'pending', 'out', 'active'] as const)
      for (const silent of [true, false])
        expect(JSON.stringify(accountRows(subscription({ state, silent }), now))).not.toContain(
          '"subscribe"',
        );
    expect(JSON.stringify(account({ state: 'none', silent: true }))).not.toContain('Subscribe');
    expect(account({ state: 'none', paying: 'processing' })[0]![0]).toBe('Not confirmed yet');
  });

  it('waits for the browser until there is something, and says that it did not open', () => {
    expect(account({ state: 'none', subscribing: true })).toEqual([
      ['Finish in your browser', `${APP_NAME} continues here by itself.`, 'Cancel Open again'],
    ]);
    expect(read(accountRows(subscription({ state: 'none', subscribing: true }), now, true))[0]![0]).toBe(
      'Your browser didn’t open',
    );
    expect(accountRows(active({ subscribing: true }), now)[0]!.title).toBe('Yearly');
  });
});

describe('Settings → Remote & devices', () => {
  it('has no word while nothing is sold, Connect is off or still free', () => {
    expect(connect(null)).toEqual([]);
    expect(connect(subscription({ state: 'none' }), { state: 'off' })).toEqual([]);
    for (const state of ['none', 'out', 'failed', 'unknown', 'unread'] as const)
      expect(connect(subscription({ state }), { state: 'on' })).toEqual([]);
    expect(connect(active())).toEqual([]);
  });

  it('says on the first day what it costs, and what is free', () => {
    for (const state of ['none', 'out'] as const)
      expect(connect(subscription({ state }))).toEqual([
        [
          `${APP_NAME} Connect needs a subscription now`,
          'Your phones stay paired. 14 days free for new subscribers, then $39.99 a year or $4.99 a month.',
          'Subscribe',
        ],
        ['Free instead', 'Tailscale or Cloudflare.', 'Set up'],
      ]);
  });

  it('says that a payment never came through, and opens the store that it came from', () => {
    const failed = (store: 'web' | 'apple') =>
      connect(subscription({ state: 'failed', subscriptions: [bought({ store, state: 'failed' })] }));
    const text = 'The payment didn’t go through. Tailscale and Cloudflare still work.';
    expect(failed('web')).toEqual([['Connect is paused', text, 'Subscribe']]);
    expect(failed('apple')).toEqual([['Connect is paused', text, 'Open the App Store']]);
  });

  it('never calls it over because nobody answers', () => {
    const until = new Date(2027, 0, 7, 14).getTime();
    expect(connect(active({ silent: true, until }))).toEqual([
      ['Couldn’t check your subscription', 'Connect works until Thursday 14:00.', 'Retry'],
    ]);
    expect(connect(subscription({ state: 'unread', silent: true }))).toEqual([
      ['Couldn’t check your subscription', undefined, 'Retry'],
    ]);
  });

  it('says that this computer or one of its phones has no place', () => {
    const waiting = [
      { deviceId: 'ipad', name: 'Alex’s iPad' },
      { deviceId: 'phone', name: 'Alex’s iPhone' },
    ];
    expect(connect(active({ place: false, waiting }))).toEqual([
      ['Not one of your three devices', 'Your subscription is used by other devices.', 'Use Connect here'],
    ]);
    // With room for it, no other device is in the way.
    expect(connect(active({ place: false, devices: [] }))[0]![1]).toBeUndefined();
    expect(connect(active({ waiting }))).toEqual([
      [
        'Alex’s iPad is not one of your three devices',
        'Your subscription is used by other devices.',
        'Use Connect on it',
      ],
      [
        'Alex’s iPhone is not one of your three devices',
        'Your subscription is used by other devices.',
        'Use Connect on it',
      ],
    ]);
  });

  it('asks which device goes only when there is no place left for the one that wants it', () => {
    const waiting = [{ deviceId: 'ipad', name: 'Alex’s iPad' }];
    const two = threeDevices.slice(0, 2);
    expect(mustReplace(active({ waiting }), waiting[0])).toBe(true);
    expect(mustReplace(active({ place: false }))).toBe(true);
    // It has its place, or there is room.
    expect(mustReplace(active(), waiting[0])).toBe(false);
    expect(mustReplace(active())).toBe(false);
    expect(mustReplace(active({ waiting, devices: two }), waiting[0])).toBe(false);
    expect(mustReplace(active({ place: false, devices: two }))).toBe(false);
  });
});

describe('before the code for a phone', () => {
  it.each([
    [active(), 'go'],
    [null, 'go'],
    [subscription(), 'subscribe'],
    [subscription({ state: 'none' }), 'subscribe'],
    [subscription({ state: 'failed' }), 'subscribe'],
    [subscription({ state: 'none', subscribing: true }), 'browser'],
    [subscription({ state: 'pending', subscribing: true }), 'pending'],
    [subscription({ state: 'unread' }), 'wait'],
    [subscription({ state: 'unread', silent: true }), 'silent'],
    [subscription({ state: 'none', silent: true }), 'silent'],
    // Paid a moment ago, and this computer is about to get its place.
    [active({ place: null }), 'wait'],
    [active({ place: null, silent: true }), 'silent'],
    [active({ place: false, devices: [] }), 'add'],
    [active({ place: false }), 'replace'],
  ] as const)('%#: %s', (sub, step) => {
    expect(pairStep(sub, undefined)).toBe(step);
  });

  it('waits for the browser while somebody signs in there', () => {
    const waiting = { state: 'waiting', number: 1, url: '', available: true } as AccountStatus;
    expect(pairStep(subscription(), waiting)).toBe('browser');
  });
});

it('asks about a phone that was just paired, if there is no place left for it', () => {
  const phone = (deviceId: string) => ({ deviceId, name: deviceId });
  const waiting = [phone('before'), phone('new')];
  expect(newPhone(active({ waiting }), ['before'])?.deviceId).toBe('new');
  expect(newPhone(active({ waiting }), ['before', 'new'])).toBeUndefined();
  // With room it gets its place by itself. And without a place for the computer it would not help.
  expect(newPhone(active({ waiting, devices: threeDevices.slice(0, 2) }), ['before'])).toBeUndefined();
  expect(newPhone(active({ waiting, place: false }), ['before'])).toBeUndefined();
});

it('names the devices, and tells twins apart', () => {
  expect(deviceRows(threeDevices, now).map(({ name, added: day }) => [name, day])).toEqual([
    ['This Mac', 'Added 2 January'],
    ['Alex’s iPhone', 'Added 2 January'],
    ['Pixel 10', 'Added 5 January'],
  ]);
  const unknown = (id: string, system: 'ios' | 'windows' | null, d = 2) => ({ id, system, added: added(d) });
  expect(
    deviceRows(
      [unknown('a', 'ios'), unknown('b', 'ios'), unknown('c', 'ios', 3), unknown('d', null)],
      now,
    ).map(({ name }) => name),
  ).toEqual(['iPhone (1)', 'iPhone (2)', 'iPhone', 'Device']);
  expect(deviceRows([{ ...unknown('a', 'windows'), here: true }], now)[0]!.name).toBe('This computer');
});

it('says before a sign-out that the phones lose their way, only where that is so', () => {
  expect(signOutCosts(active())).toEqual({
    title: 'Sign out?',
    body: 'If you stay signed out, phones lose Connect on this computer within three days. Your subscription goes on.',
  });
  for (const sub of [null, undefined, subscription({ state: 'none' }), active({ place: false })])
    expect(signOutCosts(sub)).toBeUndefined();
});
