import { type AccountStatus, APP_NAME } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { type AccountHere, accountMenu, accountNews, accountRow, accountShown } from './logic.ts';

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
  const shown = (status: object | null | undefined, here: Partial<AccountHere> = {}) =>
    accountShown(status as AccountStatus, { ...none, ...here });

  it('is nobody without an answer, without an account and before the service offers it', () => {
    expect(shown(undefined)).toBe(false);
    expect(shown(null, { problem: 'signOut' })).toBe(false);
    expect(shown({ state: 'out', available: false })).toBe(false);
    for (const problem of ['signIn', 'storage'] as const)
      expect(shown({ state: 'out', available: false }, { problem })).toBe(false);
  });

  it('is everybody who is offered one, and whoever still has something here', () => {
    expect(shown({ state: 'out', available: true })).toBe(true);
    for (const why of ['locked', 'unfinished', 'ended'])
      expect(shown({ state: 'out', available: false, why }), why).toBe(true);
    for (const state of ['waiting', 'finishing', 'in'])
      expect(shown({ state, available: false }), state).toBe(true);
    expect(shown({ state: 'out', available: false }, { problem: 'signOut' })).toBe(true);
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
  [
    { state: 'out' },
    { problem: 'signOut' },
    'Sign-out didn’t finish',
    'Your sign-in is still saved on this computer.',
    'warn',
    'Try again>signOut',
  ],
])('%j %j says %s', (status, here, ...says) => {
  expect(row(status, here as Partial<AccountHere>)).toEqual(says);
});

it('names the Keychain only on a Mac', () => {
  expect(row({ state: 'out', why: 'locked' }, {}, false)[1]).toBe(
    'Unlock your computer’s password storage, then try again.',
  );
});

it('says when the account was last checked, with the day if that was not today', () => {
  const hint = (checkedAt: number) => row({ ...inside, stale: true, checkedAt })[1];
  expect(hint(now - 60_000)).toMatch(/^Google\. Last checked at \d\d.\d\d/);
  expect(hint(now - 48 * 3600_000)).toMatch(/^Google\. Last checked on .*3/);
  expect(hint(0)).toBe('Google');
  expect(row({ ...inside, way: 'password' })[1]).toBe('Email and password');
});

it('lets somebody remove what is left where nobody can sign in, and offers nothing else', () => {
  for (const why of ['unfinished', 'ended'])
    expect(row({ state: 'out', why, available: false })[3]).toBe('Sign out>signOut');
});

it('shows which button works', () => {
  const buttons = (status: object, busy: AccountHere['busy']) =>
    accountRow({ available: true, ...status } as AccountStatus, { ...none, busy }, { mac: true })
      .buttons.filter((b) => b.busy)
      .map((b) => b.label);
  expect(buttons({ state: 'out' }, 'signIn')).toEqual(['Opening…']);
  expect(buttons({ state: 'finishing' }, 'cancel')).toEqual(['Cancel']);
  expect(buttons({ state: 'out', why: 'locked' }, 'check')).toEqual(['Checking…']);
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
