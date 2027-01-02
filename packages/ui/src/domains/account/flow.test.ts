import type { AccountStatus } from '@aieditor/shared';
import { beforeEach, expect, it, vi } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { ApiError } from '../../api/client.ts';
import { AccountFlow } from './flow.ts';

const url = 'https://account.example.test/login?x=1';
const out: AccountStatus = { state: 'out', available: true };
const inside: AccountStatus = {
  ...{ state: 'in', email: 'a•••@example.com', way: 'google', checkedAt: 1, stale: false },
  available: true,
};

let api: FakeApi;
let flow: AccountFlow;
let status: AccountStatus | null;
const bridge = { openInBrowser: vi.fn(async (_url: string) => true), comeForward: vi.fn() };
const says = async (next: AccountStatus) => {
  status = next;
  api.emit('account.changed', null);
  await flush();
};

beforeEach(() => {
  vi.clearAllMocks();
  bridge.openInBrowser.mockResolvedValue(true);
  status = out;
  api = new FakeApi()
    .answer('account.status', () => status)
    .answer('account.signIn', () => {
      status = { state: 'waiting', url, available: true };
      return { url };
    })
    .answer('account.cancel', () => {
      status = out;
      return status;
    })
    .answer('account.signOut', () => {
      status = out;
      return status;
    })
    .answer('account.refresh', () => status);
  api.state = 'open';
  flow = new AccountFlow(api, bridge);
});

it('asks nothing by itself', async () => {
  await flush();
  expect(api.calls).toEqual([]);
});

it('starts one sign-in for two presses, and opens its link once', async () => {
  await Promise.all([flow.signIn(), flow.signIn()]);
  expect(api.callsOf('account.signIn')).toBe(1);
  expect(bridge.openInBrowser.mock.calls).toEqual([[url]]);
  expect(flow.status.getSnapshot().data).toMatchObject({ state: 'waiting' });
  expect(flow.here()).toMatchObject({ busy: undefined, unopened: undefined });
});

it('keeps the link when the browser does not open', async () => {
  bridge.openInBrowser.mockResolvedValueOnce(false);
  await flow.signIn();
  expect(flow.here().unopened).toBe(url);
  bridge.openInBrowser.mockRejectedValueOnce(new Error('no window'));
  await flow.signIn();
  expect(flow.here().unopened).toBe(url);
  await flow.cancel();
  expect(flow.here().unopened).toBeUndefined();
});

it.each(['http://account.example.test/', 'file:///etc/hosts', 'javascript:alert(1)', ''])(
  'never opens %j',
  async (bad) => {
    api.answer('account.signIn', () => ({ url: bad }));
    await flow.signIn();
    expect(await flow.openPage(bad)).toBe(false);
    expect(bridge.openInBrowser).not.toHaveBeenCalled();
    expect(flow.here().unopened).toBe(bad);
  },
);

it('tells what a failed sign-in means, and forgets it where somebody is signed in', async () => {
  const fails = (code: string) =>
    api.answer('account.signIn', () => {
      throw new ApiError({ code, message: 'raw text' } as never);
    });
  fails('unsupported');
  await flow.signIn();
  expect(flow.here()).toMatchObject({ busy: undefined, problem: 'storage' });
  fails('conflict');
  await flow.signIn();
  expect(flow.here().problem).toBe('signIn');
  status = inside;
  await flow.signIn();
  expect(flow.here().problem).toBeUndefined();
});

it('opens nothing when the link comes after a cancel', async () => {
  let answer = (_: { url: string }) => {};
  api.answer('account.signIn', () => new Promise((resolve) => (answer = resolve)));
  const pressed = flow.signIn();
  await flow.cancel();
  answer({ url });
  await pressed;
  expect(bridge.openInBrowser).not.toHaveBeenCalled();
  expect(flow.here()).toMatchObject({ busy: undefined, arrived: 0 });
});

it('says that a sign-out did not finish until one does', async () => {
  api.answer('account.signOut', () => {
    throw new ApiError({ code: 'conflict', message: 'raw text' });
  });
  await flow.signOut();
  expect(flow.here().problem).toBe('signOut');
  api.answer('account.signOut', () => out);
  await flow.signOut();
  expect(flow.here().problem).toBeUndefined();
});

it('counts a sign-in from here when it arrives, once, and brings the window forward', async () => {
  await flow.signIn();
  await says({ state: 'finishing', available: true });
  expect(flow.here().arrived).toBe(0);
  await says(inside);
  expect(flow.here().arrived).toBe(1);
  await says({ ...inside, checkedAt: 2 });
  expect(flow.here().arrived).toBe(1);
  expect(bridge.comeForward).toHaveBeenCalledTimes(1);
});

it('counts one that arrives while the connection is away', async () => {
  await flow.signIn();
  api.setState('connecting');
  status = inside;
  api.setState('open');
  await flush();
  expect(flow.here().arrived).toBe(1);
});

it('does not count a session that was there, one from elsewhere, or one after a cancel', async () => {
  flow.status.subscribe(() => {});
  await says(inside);
  await says(out);
  await says({ state: 'finishing', available: true });
  await says(inside);
  await says(out);
  await flow.signIn();
  await flow.cancel();
  await says(inside);
  await says(out);
  await flow.signIn();
  await says({ ...out, why: 'unfinished' });
  await says(inside);
  expect(flow.here().arrived).toBe(0);
  expect(bridge.comeForward).not.toHaveBeenCalled();
});
