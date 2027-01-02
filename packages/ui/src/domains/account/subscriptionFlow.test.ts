import type { AccountState, AccountSubscription } from '@aieditor/shared';
import { expect, it, vi } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { subscription } from '../../../test/support/subscription.ts';
import { AccountFlow } from './flow.ts';
import { SubscriptionFlow } from './subscriptionFlow.ts';

async function rig(state: AccountState = { state: 'out' }, sub: AccountSubscription = subscription()) {
  const api = new FakeApi();
  const now = { account: state, sub };
  const bridge = { openInBrowser: vi.fn(async (_: string) => true), comeForward: vi.fn() };
  const view = new EventTarget();
  api
    .answer('account.status', () => ({ ...now.account, available: true }))
    .answer('account.subscription', () => now.sub)
    .answer('account.subscription.check', () => now.sub)
    .answer('account.subscribe', () => ({ url: 'https://account.example.test/subscribe#mark' }))
    .answer('account.subscribe.cancel', () => null)
    .answer('account.signOut', () => null)
    .answer('account.signIn', () => {
      now.account = { state: 'waiting', number: 7, url: 'https://account.example.test/subscribe?x=1' };
      return { url: now.account.url, number: 7 };
    });
  api.setState('open');
  const account = new AccountFlow(api, bridge);
  const flow = new SubscriptionFlow(api, account, bridge, view as never);
  const reading = [account.status.subscribe(() => {}), flow.status.subscribe(() => {})];
  await flush();
  return {
    api,
    now,
    bridge,
    account,
    flow,
    reading,
    focus: async () => {
      view.dispatchEvent(new Event('focus'));
      await flush();
    },
    changed: async () => {
      api.emit('account.changed', null);
      await flush();
    },
    checks: () => api.callsOf('account.subscription.check'),
  };
}
const signedIn: AccountState = {
  state: 'in',
  number: 7,
  email: 'a•••@example.test',
  way: 'github',
  checkedAt: 1,
  stale: false,
};

it('opens the page for the account here, and asks only when somebody comes back', async () => {
  const r = await rig(signedIn, subscription({ state: 'none', subscribing: true }));
  await r.focus();
  expect(r.checks()).toBe(0);
  await r.flow.begin();
  expect(r.bridge.openInBrowser).toHaveBeenLastCalledWith('https://account.example.test/subscribe#mark');
  await r.focus();
  await r.focus();
  // They were not done, so each return counts.
  expect(r.checks()).toBe(2);
  r.now.sub = subscription({ state: 'active' });
  await r.focus();
  await r.focus();
  expect(r.checks()).toBe(3);
});

it('signs in with the same page, and does not pull this window before the payment', async () => {
  const r = await rig();
  await r.flow.begin();
  expect(r.api.calls.find(({ method }) => method === 'account.signIn')?.params).toEqual({ to: 'subscribe' });
  expect(r.api.callsOf('account.subscribe')).toBe(0);
  // Still signing in: the daemon hears of that by itself.
  await r.focus();
  expect(r.checks()).toBe(0);
  r.now.account = signedIn;
  r.now.sub = subscription({ state: 'none', subscribing: true });
  await r.changed();
  expect(r.bridge.comeForward).not.toHaveBeenCalled();
  expect(r.account.here().arrived).toBe(0);
  await r.focus();
  expect(r.checks()).toBe(1);
});

it('comes forward for somebody who has paid before and only signs in', async () => {
  const r = await rig();
  await r.account.signIn('connect');
  r.now.account = signedIn;
  await r.changed();
  expect(r.bridge.comeForward).toHaveBeenCalledTimes(1);
});

it('opens the same sign-in again instead of beginning another one', async () => {
  const r = await rig();
  await r.flow.begin();
  await r.flow.begin();
  expect(r.api.callsOf('account.signIn')).toBe(1);
  expect(r.bridge.openInBrowser).toHaveBeenCalledTimes(2);
});

it('keeps the link of a page that did not open, until something else is pressed', async () => {
  const r = await rig(signedIn, subscription({ state: 'none' }));
  r.bridge.openInBrowser.mockResolvedValueOnce(false);
  await r.flow.begin();
  expect(r.flow.unopened()).toBe('https://account.example.test/subscribe#mark');
  await r.flow.cancel();
  expect(r.flow.unopened()).toBeUndefined();
  await r.focus();
  expect(r.checks()).toBe(0);
});

it('cancels a sign-in that is for it too', async () => {
  const r = await rig();
  await r.flow.begin();
  await r.flow.cancel();
  expect(r.api.calls.find(({ method }) => method === 'account.signOut')?.params).toEqual({ number: 7 });
  expect(r.api.callsOf('account.subscribe.cancel')).toBe(1);
});

it('asks once after a visit to the website, and again only if that had no answer', async () => {
  const r = await rig(signedIn, subscription({ state: 'active' }));
  await r.flow.page('manage');
  expect(r.bridge.openInBrowser).toHaveBeenLastCalledWith('https://account.norrbits.com/account');
  r.api.answer('account.subscription.check', () => Promise.reject(new Error('offline')));
  await r.focus();
  r.api.answer('account.subscription.check', () => r.now.sub);
  await r.focus();
  await r.focus();
  expect(r.checks()).toBe(2);
  r.bridge.openInBrowser.mockResolvedValueOnce(false);
  await expect(r.flow.page('apple')).rejects.toThrow('didn’t open');
});

it('switches the account: out of this one first, and into another only when that is done', async () => {
  const r = await rig(signedIn, subscription({ state: 'none' }));
  await r.account.switchAccount(7);
  expect(r.api.callsOf('account.signIn')).toBe(0);
  r.api.answer('account.signOut', () => {
    r.now.account = { state: 'out' };
    return null;
  });
  await r.account.switchAccount(7);
  expect(r.api.callsOf('account.signIn')).toBe(1);
});
