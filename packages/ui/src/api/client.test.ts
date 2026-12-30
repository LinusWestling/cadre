import { CLOSE } from '@aieditor/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiClient,
  DEVICE_TOKEN_KEY,
  HANDSHAKE_TIMEOUT_MS,
  PAUSE_GRACE_MS,
  PausedError,
  PING_EVERY_MS,
  PING_TIMEOUT_MS,
  WAKE_PING_TIMEOUT_MS,
} from './client.ts';

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: Array<{ type: string; id?: number; method?: string; token?: string; params?: unknown }> = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  constructor() {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  /** Like a dead network: asking to close is not answered by a close event. */
  close() {
    this.readyState = 2;
  }
  welcome(role = 'device') {
    this.readyState = 1;
    this.onopen?.();
    this.onmessage?.({ data: JSON.stringify({ type: 'welcome', role, app: {} }) });
  }
  /** Answer the last request of this method. */
  answer(method: string, result: unknown = {}) {
    const id = this.sent.filter((f) => f.method === method).at(-1)?.id;
    this.onmessage?.({ data: JSON.stringify({ type: 'res', id, ok: true, result }) });
  }
  get methods() {
    return this.sent.flatMap((f) => f.method ?? []);
  }
  serverClose(code: number, reason = '') {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

const socket = () => FakeSocket.all.at(-1) as FakeSocket;
const stored = new Map<string, string>();
let api: ApiClient;

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  stored.clear();
  stored.set(DEVICE_TOKEN_KEY, 'tok');
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('location', { protocol: 'https:', host: 'mac.example.ts.net' });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => stored.set(k, v),
    removeItem: (k: string) => stored.delete(k),
  });
  api = new ApiClient('tok');
  api.connect();
});
afterEach(() => {
  api.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('keeps large image sends below a one MiB message limit on a supporting phone socket', async () => {
  socket().onmessage?.({
    data: JSON.stringify({ type: 'welcome', role: 'device', app: {}, requestParts: true }),
  });
  const params = {
    sessionId: 's',
    text: '🔎'.repeat(100000) + 'a' + '🔎'.repeat(100000),
    images: Array.from({ length: 5 }, () => ({ mimeType: 'image/jpeg' as const, data: 'a'.repeat(510000) })),
  };
  const call = api.call('session.prompt', params);
  await Promise.resolve();
  const parts = socket().sent.filter((f) => f.type === 'part') as unknown as {
    data: string;
    more: boolean;
  }[];
  expect(parts.length).toBeGreaterThan(2);
  expect(parts.every((p) => !/[\uD800-\uDBFF]$/.test(p.data))).toBe(true);
  expect(parts.every((p, i) => JSON.stringify(p).length < 1048576 && p.more === i < parts.length - 1)).toBe(
    true,
  );
  const req = JSON.parse(parts.map((p) => p.data).join(''));
  socket().onmessage?.({ data: JSON.stringify({ type: 'res', id: req.id, ok: true, result: null }) });
  await call;
  expect(req.params).toEqual(params);
});
describe('reconnect', () => {
  it('replaces a socket that never finishes the handshake', async () => {
    await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT_MS + 1000);
    expect(FakeSocket.all).toHaveLength(2);
    socket().welcome();
    expect(api.state).toBe('open');
  });

  it('notices a socket that stays open but stops answering', async () => {
    socket().welcome();
    const call = expect(api.call('app.info', {})).rejects.toThrow('disconnected');
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS + PING_TIMEOUT_MS + 1000);
    await call;
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('checks the socket on wake and keeps one that answers', async () => {
    socket().welcome();
    api.wake();
    expect(socket().sent.at(-1)?.method).toBe('app.info');
    socket().onmessage?.({ data: JSON.stringify({ type: 'res', id: 99, ok: true, result: {} }) });
    await vi.advanceTimersByTimeAsync(WAKE_PING_TIMEOUT_MS);
    expect(FakeSocket.all).toHaveLength(1);
    api.wake();
    await vi.advanceTimersByTimeAsync(WAKE_PING_TIMEOUT_MS + 1000);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('retries at once, even over a socket still connecting', () => {
    api.retry();
    expect(FakeSocket.all).toHaveLength(2);
    socket().welcome();
    expect(api.state).toBe('open');
  });

  it('keeps the token when the daemon only says the hello was late', async () => {
    socket().serverClose(CLOSE.unauthorized, 'hello timeout');
    expect(api.state).toBe('offline');
    await vi.advanceTimersByTimeAsync(1000);
    socket().welcome();
    expect(socket().sent[0]?.token).toBe('tok');
  });

  it('gives up on a refused token only after repeats, and never deletes it', async () => {
    for (let i = 0; i < 2; i++) {
      socket().serverClose(CLOSE.unauthorized, 'unauthorized');
      expect(api.state).toBe('offline');
      await vi.advanceTimersByTimeAsync(2000);
    }
    socket().serverClose(CLOSE.unauthorized, 'unauthorized');
    expect(api.state).toBe('unauthorized');
    expect(stored.get(DEVICE_TOKEN_KEY)).toBe('tok');
    api.retry();
    socket().welcome();
    expect(api.state).toBe('open');
  });

  it('waits as long as a rate limit says', async () => {
    socket().serverClose(CLOSE.rateLimited, 'retry in 30s');
    await vi.advanceTimersByTimeAsync(29_000);
    expect(FakeSocket.all).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('forgets the token on a revoke and stays put', async () => {
    socket().welcome();
    socket().serverClose(CLOSE.revoked, 'revoked');
    api.wake();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.state).toBe('unauthorized');
    expect(stored.has(DEVICE_TOKEN_KEY)).toBe(false);
    expect(FakeSocket.all).toHaveLength(1);
  });
});

const tick = () => vi.advanceTimersByTimeAsync(0);
const subscriptions = () =>
  socket()
    .sent.filter((f) => f.method === 'events.subscribe')
    .map((f) => f.params as { topics: string[]; sessions?: string[] });

describe('subscription', () => {
  it('goes out before the calls of the same tick, once', async () => {
    socket().welcome();
    await tick();
    expect(subscriptions()).toEqual([{ topics: [], sessions: [] }]);
    api.on('session.item', () => {});
    for (const id of ['a', 'b']) {
      api.follow(id);
      void api.call('session.get', { sessionId: id }).catch(() => {});
    }
    await tick();
    expect(socket().methods.slice(1)).toEqual(['events.subscribe', 'session.get', 'session.get']);
    expect(subscriptions().at(-1)).toEqual({ topics: ['session.item'], sessions: ['a', 'b'] });
  });

  it('comes first on a new connection too', async () => {
    api.follow('a');
    api.onState(() => {
      if (api.state === 'open') void api.call('session.get', { sessionId: 'a' }).catch(() => {});
    });
    socket().welcome();
    await tick();
    expect(socket().methods).toEqual(['events.subscribe', 'session.get']);
    socket().serverClose(1006);
    await vi.advanceTimersByTimeAsync(1000);
    socket().welcome();
    await tick();
    expect(socket().methods).toEqual(['events.subscribe', 'session.get']);
  });

  it('follows a session until its last reader leaves, and says nothing when nothing changed', async () => {
    socket().welcome();
    const offs = [api.follow('a'), api.follow('a')];
    await tick();
    offs[0]?.();
    offs[1]?.();
    offs[1] = api.follow('a');
    await tick();
    expect(subscriptions()).toEqual([{ topics: [], sessions: ['a'] }]);
    offs[1]?.();
    await tick();
    expect(subscriptions().at(-1)).toEqual({ topics: [], sessions: [] });
  });

  it('asks for every session when there are more than the daemon takes', async () => {
    socket().welcome();
    for (let i = 0; i < 65; i++) api.follow(`s${i}`);
    await tick();
    expect(subscriptions().at(-1)).toEqual({ topics: [] });
  });

  it('is for every session on the desktop', async () => {
    socket().welcome('desktop');
    api.follow('a');
    await tick();
    expect(subscriptions()).toEqual([{ topics: [] }]);
  });
});

describe('pause', () => {
  const MINUTE = 60_000;

  it('closes at once when nothing is in flight, and stays closed', async () => {
    socket().welcome();
    await tick();
    const states: string[] = [];
    api.onState(() => states.push(api.state));
    api.pause();
    expect(socket().readyState).toBe(2);
    expect(states).toEqual(['paused']);
    expect(api.paused).toBe(true);
    await expect(api.call('app.info', {})).rejects.toBeInstanceOf(PausedError);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(FakeSocket.all).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);

    api.wake();
    api.wake();
    expect(FakeSocket.all).toHaveLength(2);
    socket().welcome();
    expect(states).toEqual(['paused', 'connecting', 'open']);
  });

  it('waits for the calls in flight and the ones they lead to', async () => {
    socket().welcome();
    const done = api.call('session.list', {}).then(() => api.call('app.info', {}));
    await tick();
    api.pause();
    expect(api.state).toBe('open');
    socket().answer('session.list');
    await tick();
    expect(api.state).toBe('open');
    socket().answer('app.info');
    await done;
    await tick();
    expect(api.state).toBe('paused');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not wait longer than the grace', async () => {
    socket().welcome();
    const call = expect(api.call('app.info', {})).rejects.toBeInstanceOf(PausedError);
    api.pause();
    await vi.advanceTimersByTimeAsync(PAUSE_GRACE_MS);
    await call;
    expect(api.state).toBe('paused');
    expect(socket().readyState).toBe(2);
  });

  it('keeps the socket through a quick look away', async () => {
    socket().welcome();
    const call = api.call('session.list', {});
    await tick();
    api.pause();
    await vi.advanceTimersByTimeAsync(1000);
    api.wake();
    socket().answer('session.list', []);
    await call;
    await vi.advanceTimersByTimeAsync(PAUSE_GRACE_MS * 2);
    expect(api.state).toBe('open');
    expect(FakeSocket.all).toHaveLength(1);
    // And the heartbeat is back.
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS + PING_TIMEOUT_MS);
    expect(FakeSocket.all.length).toBeGreaterThan(1);
  });

  it('does not trust a socket that was frozen with the page', async () => {
    socket().welcome();
    const call = expect(api.call('app.info', {})).rejects.toBeInstanceOf(PausedError);
    api.pause();
    vi.setSystemTime(Date.now() + 10 * MINUTE);
    api.wake();
    await call;
    expect(FakeSocket.all).toHaveLength(2);
    expect(api.state).toBe('connecting');
  });

  it('does not reconnect when the socket drops while away', async () => {
    socket().welcome();
    api.call('app.info', {}).catch(() => {});
    api.pause();
    socket().serverClose(1006);
    expect(api.state).toBe('paused');
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('stops an ongoing retry', async () => {
    socket().serverClose(1006);
    expect(api.state).toBe('offline');
    api.pause();
    expect(api.state).toBe('paused');
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('holds calls made while it comes back, and fails them only if it does not', async () => {
    socket().welcome();
    api.pause();
    api.wake();
    const call = api.call('session.list', {});
    socket().welcome();
    await tick();
    expect(socket().methods).toEqual(['events.subscribe', 'session.list']);
    socket().answer('session.list', []);
    await expect(call).resolves.toEqual([]);

    api.pause();
    api.wake();
    const lost = expect(api.call('session.list', {})).rejects.toThrow('disconnected');
    socket().serverClose(1006);
    await lost;
    expect(api.state).toBe('offline');
    await expect(api.call('session.list', {})).rejects.toThrow('not connected');
  });

  it('follows a pairing that is confirmed while the app is away, not one on screen', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('navigator', {});
    for (const visibilityState of ['visible', 'hidden']) {
      vi.stubGlobal('document', { visibilityState });
      const pairing = api.pair('123', 'phone', { onWords: () => {} });
      api.pause();
      expect(api.paused).toBe(false);
      socket().welcome();
      await pairing;
      await vi.advanceTimersByTimeAsync(PAUSE_GRACE_MS);
      expect(api.state).toBe(visibilityState === 'hidden' ? 'paused' : 'open');
    }
    api.wake();
    socket().welcome();
    expect(api.state).toBe('open');
  });

  it('never happens while pairing, without a pairing, or on the desktop', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('navigator', {});
    const pairing = api.pair('123', 'phone', { onWords: () => {} });
    api.pause();
    expect(socket().readyState).toBe(0);
    expect(api.paused).toBe(false);
    socket().serverClose(CLOSE.unauthorized, 'wrong code');
    await expect(pairing).rejects.toThrow('wrong code');
    api.pause();
    expect(api.state).toBe('unauthorized');

    const desktop = new ApiClient('desktop token');
    desktop.connect();
    socket().welcome('desktop');
    desktop.pause();
    expect(desktop.state).toBe('open');
    expect(desktop.paused).toBe(false);
    desktop.close();
  });

  it('a revoke while away still counts', async () => {
    socket().welcome();
    api.call('app.info', {}).catch(() => {});
    api.pause();
    socket().serverClose(CLOSE.revoked, 'revoked');
    expect(api.state).toBe('unauthorized');
    expect(api.paused).toBe(false);
  });
});

it('dismisses web notifications and retires the subscription on forget', async () => {
  const close = vi.fn(),
    unsubscribe = vi.fn();
  vi.stubGlobal('navigator', {
    serviceWorker: {
      getRegistration: async () => ({
        getNotifications: async () => [{ close }],
        pushManager: { getSubscription: async () => ({ unsubscribe }) },
      }),
    },
  });
  api.forgetDevice();
  await vi.advanceTimersByTimeAsync(0);
  expect(close).toHaveBeenCalledOnce();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it.each([false, true])(
  'cleans up declarative push without a worker unless paired again (%s)',
  async (pairedAgain) => {
    const unsubscribe = vi.fn();
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => undefined } });
    vi.stubGlobal('window', {
      pushManager: {
        getSubscription: async () => {
          if (pairedAgain) stored.set(DEVICE_TOKEN_KEY, 'another');
          return { unsubscribe };
        },
      },
    });
    api.forgetDevice();
    await vi.advanceTimersByTimeAsync(0);
    expect(unsubscribe).toHaveBeenCalledTimes(pairedAgain ? 0 : 1);
  },
);
