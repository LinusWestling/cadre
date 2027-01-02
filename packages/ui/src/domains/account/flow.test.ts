import type { AccountStatus } from '@aieditor/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { ApiError } from '../../api/client.ts';
import { AccountFlow } from './flow.ts';

const out: AccountStatus = { state: 'out', available: true };
const linkOf = (number: number) => `https://account.example.test/login?x=${number}`;
const url = linkOf(1);
const inside = (number: number): AccountStatus => ({
  ...{ state: 'in', number, email: 'a•••@example.com', way: 'google', checkedAt: 1, stale: false },
  available: true,
});

/** The daemon's side, for as many windows as a test needs: one sign-in at a time, each with its number. */
function computer() {
  const windows: FakeApi[] = [];
  const pc = {
    status: out as AccountStatus | null,
    newest: 0,
    /** What changes is told to the windows that are connected. */
    async says(next: AccountStatus) {
      pc.status = next;
      for (const api of windows) if (api.state === 'open') api.emit('account.changed', null);
      await flush();
    },
    window() {
      const api = new FakeApi()
        .answer('account.status', () => pc.status)
        .answer('account.refresh', () => pc.status)
        .answer('account.signIn', () => {
          const number = ++pc.newest;
          void pc.says({ state: 'waiting', number, url: linkOf(number), available: true });
          return { url: linkOf(number), number };
        })
        .answer('account.signOut', ({ number }) => {
          if (!pc.status || !('number' in pc.status) || pc.status.number !== number)
            throw new ApiError({ code: 'conflict', message: 'over' });
          void pc.says(out);
          return out;
        });
      api.state = 'open';
      windows.push(api);
      const bridge = { openInBrowser: vi.fn(async (_url: string) => true), comeForward: vi.fn() };
      return { api, bridge, flow: new AccountFlow(api, bridge) };
    },
  };
  return pc;
}

let pc: ReturnType<typeof computer>;
let api: FakeApi;
let flow: AccountFlow;
let bridge: ReturnType<ReturnType<typeof computer>['window']>['bridge'];

beforeEach(() => {
  pc = computer();
  ({ api, flow, bridge } = pc.window());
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
  expect(flow.here().unopened).toBe(linkOf(2));
  await flow.cancel(pc.newest);
  expect(flow.here().unopened).toBeUndefined();
});

it.each(['http://account.example.test/', 'file:///etc/hosts', 'javascript:alert(1)', ''])(
  'never opens %j',
  async (bad) => {
    api.answer('account.signIn', () => ({ url: bad, number: 1 }));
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
  pc.status = inside(1);
  await flow.signIn();
  expect(flow.here().problem).toBeUndefined();
});

it('opens nothing when the link comes after another press, and ends that sign-in', async () => {
  pc.status = inside(7);
  let answer = (_: { url: string; number: number }) => {};
  api.answer('account.signIn', () => new Promise((resolve) => (answer = resolve)));
  const pressed = flow.signIn();
  await flow.cancel(7);
  answer({ url, number: 8 });
  await pressed;
  expect(bridge.openInBrowser).not.toHaveBeenCalled();
  expect(api.calls.at(-1)).toEqual({ method: 'account.signOut', params: { number: 8 } });
  expect(flow.here()).toMatchObject({ busy: undefined, arrived: 0 });
});

it('leaves it to the daemon what a sign-out came to, also when the connection was lost', async () => {
  await pc.says(inside(1));
  flow.status.subscribe(() => {});
  await flush();
  const stuck: AccountStatus = { state: 'leaving', number: 1, stuck: true, available: true };
  api.answer('account.signOut', () => {
    void pc.says(stuck);
    throw new ApiError({ code: 'conflict', message: 'raw text' });
  });
  await flow.signOut(1);
  expect(flow.here()).toMatchObject({ busy: undefined, problem: undefined });
  expect(flow.status.getSnapshot().data).toEqual(stuck);

  // It never arrived there, so they are still signed in and nothing else is said.
  await pc.says(inside(2));
  api.answer('account.signOut', () => {
    api.setState('offline');
    throw new Error('disconnected');
  });
  await flow.signOut(2);
  expect(flow.here()).toMatchObject({ busy: undefined, problem: undefined });
  api.setState('open');
  await flush();
  expect(flow.status.getSnapshot().data).toEqual(inside(2));
});

it('names the sign-in that a press is about, also when another one is there by now', async () => {
  flow.status.subscribe(() => {});
  await pc.says(inside(1));
  pc.status = inside(2);
  await flow.signOut(1);
  expect(api.calls.filter(({ method }) => method === 'account.signOut')).toEqual([
    { method: 'account.signOut', params: { number: 1 } },
  ]);
  expect(flow.status.getSnapshot().data).toEqual(inside(2));
});

describe('a sign-in that arrives', () => {
  const arrived = (one: { flow: AccountFlow; bridge: typeof bridge }) => [
    one.flow.here().arrived,
    one.bridge.comeForward.mock.calls.length,
  ];

  it('counts once where it began, and brings that window forward', async () => {
    const other = pc.window();
    other.flow.status.subscribe(() => {});
    await flow.signIn();
    await pc.says({ state: 'finishing', number: 1, available: true });
    expect(flow.here().arrived).toBe(0);
    await pc.says(inside(1));
    await pc.says({ ...inside(1), stale: true } as AccountStatus);
    expect(arrived({ flow, bridge })).toEqual([1, 1]);
    expect(arrived(other)).toEqual([0, 0]);
  });

  it('counts only in the window whose sign-in it is, when one was away while another took over', async () => {
    const second = pc.window();
    await flow.signIn();
    api.setState('offline');
    await second.flow.cancel(1);
    await second.flow.signIn();
    await pc.says(inside(2));
    api.setState('open');
    await flush();
    expect(flow.status.getSnapshot().data).toEqual(inside(2));
    expect(arrived({ flow, bridge })).toEqual([0, 0]);
    expect(arrived(second)).toEqual([1, 1]);
  });

  it('counts when the connection went away before this window had read anything about it', async () => {
    flow.visit('account');
    await flush();
    expect(flow.status.getSnapshot().data).toEqual(out);
    // The link comes, and no answer about the state.
    api.answer('account.status', () => new Promise(() => {}));
    await flow.signIn();
    api.setState('offline');
    await flush();
    expect(flow.status.getSnapshot()).toMatchObject({ data: out, loading: false });
    pc.status = inside(1);
    api.answer('account.status', () => pc.status);
    api.setState('open');
    await flush();
    expect(arrived({ flow, bridge })).toEqual([1, 1]);
  });

  it('does not count a session that was there, one from elsewhere, or one that was cancelled or failed', async () => {
    flow.status.subscribe(() => {});
    await pc.says(inside(50));
    await pc.says(out);
    await flow.signIn();
    await flow.cancel(1);
    await pc.says(inside(51));
    await pc.says(out);
    await flow.signIn();
    await pc.says({ ...out, why: 'unfinished' } as AccountStatus);
    await pc.says(inside(52));
    expect(arrived({ flow, bridge })).toEqual([0, 0]);
  });
});

describe('looking when Settings opens', () => {
  const asked = () => api.callsOf('account.refresh');

  it('asks for each opening and each visit to the section, and not on the way out of it', async () => {
    flow.visit('other');
    flow.visit('other');
    expect(asked()).toBe(1);
    flow.visit('account');
    expect(asked()).toBe(2);
    flow.visit('other');
    flow.visit(null);
    expect(asked()).toBe(2);
    flow.visit('account');
    expect(asked()).toBe(3);
  });

  it('has looked only when the question to the service is answered and its answer is read', async () => {
    let answer = () => {};
    pc.status = { state: 'out', available: false };
    api.answer('account.refresh', () => new Promise((resolve) => (answer = () => resolve(pc.status))));
    flow.status.subscribe(() => {});
    flow.visit('account');
    await flush();
    expect(flow.status.getSnapshot()).toMatchObject({ loaded: true, data: { available: false } });
    expect(flow.here().looked).toBe(false);
    pc.status = out;
    answer();
    const seen: unknown[] = [];
    flow.subscribe(() => seen.push(flow.status.getSnapshot().data));
    await flush();
    expect(flow.here().looked).toBe(true);
    expect(seen).toEqual([out]);
  });

  it('waits through a lost connection, and forgets a look when Settings closes', async () => {
    flow.status.subscribe(() => {});
    api.answer('account.refresh', () => {
      api.setState('offline');
      throw new Error('disconnected');
    });
    flow.visit('account');
    await flush();
    expect(flow.here().looked).toBe(false);
    api.answer('account.refresh', () => pc.status);
    api.setState('connecting');
    api.setState('open');
    await flush();
    expect(flow.here().looked).toBe(true);
    flow.visit(null);
    expect(flow.here().looked).toBe(false);
  });

  it('does not count a look for a Settings that closed, or a read that a newer one replaced', async () => {
    flow.status.subscribe(() => {});
    await flush();
    const answers: (() => void)[] = [];
    api.answer('account.status', () => {
      const now = pc.status;
      return new Promise((resolve) => answers.push(() => resolve(now)));
    });
    flow.visit('account');
    await flush();
    // Something changes while the first answer is on its way.
    await pc.says(inside(1));
    expect(answers).toHaveLength(2);
    answers[0]!();
    await flush();
    expect(flow.here().looked).toBe(false);
    answers[1]!();
    await flush();
    expect(flow.here().looked).toBe(true);
    expect(flow.status.getSnapshot().data).toEqual(inside(1));

    flow.visit(null);
    flow.visit('account');
    flow.visit(null);
    await flush();
    for (const answer of answers) answer();
    await flush();
    expect(flow.here().looked).toBe(false);
  });

  it('takes an error of the daemon as an answer', async () => {
    api.answer('account.refresh', () => {
      throw new ApiError({ code: 'internal', message: 'raw text' });
    });
    flow.visit('account');
    await flush();
    expect(flow.here().looked).toBe(true);
  });
});
