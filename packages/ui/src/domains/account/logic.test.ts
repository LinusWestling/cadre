import { type AccountStatus, APP_NAME } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import {
  type AccountHere,
  accountGone,
  accountMenu,
  accountNews,
  accountRow,
  accountShown,
} from './logic.ts';

const none: AccountHere = { arrived: 0 };
const url = 'https://account.example.test/login?x=1';
const now = new Date(2026, 4, 5, 12).getTime();
const inside = {
  state: 'in',
  email: 'a•••@example.com',
  way: 'google',
  checkedAt: now,
  stale: false,
} as const;
const row = (status: object, here: Partial<AccountHere> = {}, mac = true) => {
  const { title, hint, warn, buttons } = accountRow(
    { available: true, ...status } as AccountStatus,
    { ...none, ...here },
    { mac, now },
  );
  return [title, hint ?? '', warn ? 'warn' : '', buttons.map((b) => `${b.label}>${b.does}`).join(' ')];
};

describe('who sees an account', () => {
  const shown = (status: object | null | undefined) => accountShown(status as AccountStatus);

  it('is nobody without an answer, without an account and before the service offers it', () => {
    expect(shown(undefined)).toBe(false);
    expect(shown(null)).toBe(false);
    // Somebody whose sign-in ended, or did not finish, has nothing here either.
    for (const why of [undefined, 'unfinished', 'ended'])
      expect(shown({ state: 'out', available: false, why }), why).toBe(false);
  });

  it('is everybody who is offered one, and whoever still has something here', () => {
    expect(shown({ state: 'out', available: true })).toBe(true);
    expect(shown({ state: 'out', available: false, why: 'locked' })).toBe(true);
    for (const state of ['waiting', 'finishing', 'in', 'leaving'])
      expect(shown({ state, available: false }), state).toBe(true);
  });
});

it.each([
  [
    { state: 'out' },
    {},
    'Not signed in',
    `Optional. ${APP_NAME} and Connect work without an account.`,
    '',
    'Sign in>signIn',
  ],
  [{ state: 'out', why: 'unfinished' }, {}, 'Sign-in didn’t finish', '', 'warn', 'Try again>signIn'],
  [{ state: 'out' }, { problem: 'signIn' }, 'Sign-in didn’t finish', '', 'warn', 'Try again>signIn'],
  [{ state: 'out', why: 'ended' }, {}, 'You were signed out', '', '', 'Sign in>signIn'],
  [
    { state: 'out', why: 'locked' },
    {},
    'Your sign-in is locked',
    'Unlock your Keychain, then try again.',
    'warn',
    'Sign out>askSignOut Try again>check',
  ],
  [
    { state: 'out' },
    { problem: 'storage' },
    `${APP_NAME} can’t sign you in here`,
    'Turn on your computer’s password storage, then try again.',
    'warn',
    'Try again>signIn',
  ],
  [
    { state: 'waiting', url },
    {},
    'Finish in your browser',
    'Sign in at account.norrbits.com. You will be signed in here too.',
    '',
    'Cancel>cancel Copy link>copy',
  ],
  [
    { state: 'waiting', url },
    { unopened: url },
    'Your browser didn’t open',
    'Copy the link and open it in any browser on this computer.',
    'warn',
    'Cancel>cancel Copy link>copy',
  ],
  [{ state: 'finishing' }, {}, 'Signing you in', '', '', 'Cancel>cancel'],
  [inside, {}, 'a•••@example.com', 'Google', '', 'Sign out>askSignOut'],
  [{ state: 'leaving', stuck: false }, {}, 'Signing you out', '', '', ''],
  [
    { state: 'leaving', stuck: true, available: false },
    {},
    'Sign-out didn’t finish',
    'Your sign-in is still saved on this computer.',
    'warn',
    'Try again>signOut',
  ],
])('%j %j says %s', (status, here, ...says) => {
  expect(row(status, here as Partial<AccountHere>)).toEqual(says);
});

it('leaves the section when it has nothing to show: to Agents if somebody saw it, else once that is settled', () => {
  const visit = (settled: boolean, seen: boolean) => accountGone({ settled, seen }, false);
  expect([visit(false, false), visit(true, false)]).toEqual([undefined, 'close']);
  expect([visit(false, true), visit(true, true)]).toEqual(['agents', 'agents']);
  expect(accountGone({ settled: true, seen: true }, true)).toBeUndefined();
  expect(accountGone(undefined, false)).toBeUndefined();
});

it('keeps the way out of what is locked, whatever a sign-in since came to', () => {
  for (const here of [{ busy: 'signIn' }, { problem: 'signIn' }, { problem: 'storage' }] as const)
    expect(row({ state: 'out', why: 'locked' }, here), JSON.stringify(here)).toEqual(
      row({ state: 'out', why: 'locked' }),
    );
});

it('names the Keychain only on a Mac', () => {
  expect(row({ state: 'out', why: 'locked' }, {}, false)[1]).toBe(
    'Unlock your computer’s password storage, then try again.',
  );
});

it('says when the account was last checked, with the day if that was not today', () => {
  const hint = (checkedAt: number) => row({ ...inside, stale: true, checkedAt })[1];
  const [today, earlier] = [now - 60_000, now - 48 * 3600_000];
  // In the language of the computer, whichever that is.
  const time = new Date(today).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const day = new Date(earlier).toLocaleDateString([], { day: 'numeric', month: 'long' });
  expect(hint(today)).toBe(`Google. Last checked at ${time}.`);
  expect(hint(earlier)).toBe(`Google. Last checked on ${day}.`);
  expect(hint(0)).toBe('Google');
  expect(row({ ...inside, way: 'password' })[1]).toBe('Email and password');
});

it('shows which button works', () => {
  const buttons = (status: object, busy: AccountHere['busy']) =>
    accountRow({ available: true, ...status } as AccountStatus, { ...none, busy }, { mac: true })
      .buttons.filter((b) => b.busy)
      .map((b) => b.label);
  expect(buttons({ state: 'out' }, 'signIn')).toEqual(['Opening…']);
  expect(buttons({ state: 'finishing' }, 'cancel')).toEqual(['Cancel']);
  expect(buttons({ state: 'out', why: 'locked' }, 'check')).toEqual(['Checking…']);
  expect(buttons({ state: 'leaving', stuck: true }, 'signOut')).toEqual(['Signing out…']);
});

it('has a menu row that starts a sign-in only where one is offered, and never says the address aloud', () => {
  const both = (status: object, here: Partial<AccountHere> = {}) => {
    const all = { available: true, ...status } as AccountStatus;
    const one = accountRow(all, { ...none, ...here }, { mac: true, now });
    return [accountMenu(one, all), accountNews(one)];
  };
  expect(both({ state: 'out', why: 'unfinished' })).toEqual([
    { label: 'Sign in', address: false, starts: true },
    'Sign-in didn’t finish.',
  ]);
  expect(both({ state: 'waiting', url })[0]).toEqual({
    label: 'Finish in your browser',
    address: false,
    starts: false,
  });
  expect(both({ state: 'out', why: 'locked' })[0]).toMatchObject({
    label: 'Your sign-in is locked',
    starts: false,
  });
  expect(both(inside)).toEqual([
    { label: 'a•••@example.com', address: true, starts: false },
    'You’re signed in.',
  ]);
});
