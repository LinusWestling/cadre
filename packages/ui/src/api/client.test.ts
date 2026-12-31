import { CLOSE } from '@aieditor/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClient, HANDSHAKE_TIMEOUT_MS, WAKE_PING_TIMEOUT_MS } from './client.ts';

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
  welcome() {
    this.readyState = 1;
    this.onopen?.();
    this.onmessage?.({ data: JSON.stringify({ type: 'welcome', role: 'desktop', app: {} }) });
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
let api: ApiClient;

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('location', { protocol: 'http:', host: '127.0.0.1:4871' });
  api = new ApiClient('tok');
  api.connect();
});
afterEach(() => {
  api.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('reconnect', () => {
  it('replaces a socket that never finishes the handshake', async () => {
    await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT_MS + 1000);
    expect(FakeSocket.all).toHaveLength(2);
    socket().welcome();
    expect(api.state).toBe('open');
  });

  it('checks the socket on wake and keeps one that answers', async () => {
    socket().welcome();
    api.wake();
    expect(socket().sent.at(-1)?.method).toBe('app.info');
    socket().onmessage?.({ data: JSON.stringify({ type: 'res', id: 99, ok: true, result: {} }) });
    await vi.advanceTimersByTimeAsync(WAKE_PING_TIMEOUT_MS);
    expect(FakeSocket.all).toHaveLength(1);
    const call = expect(api.call('app.info', {})).rejects.toThrow('disconnected');
    api.wake();
    await vi.advanceTimersByTimeAsync(WAKE_PING_TIMEOUT_MS + 1000);
    await call;
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('retries at once, even over a socket still connecting', () => {
    api.retry();
    expect(FakeSocket.all).toHaveLength(2);
    socket().welcome();
    expect(api.state).toBe('open');
  });

  it('keeps trying when the daemon only says the hello was late', async () => {
    socket().serverClose(CLOSE.unauthorized, 'hello timeout');
    expect(api.state).toBe('offline');
    await vi.advanceTimersByTimeAsync(1000);
    socket().welcome();
    expect(socket().sent[0]?.token).toBe('tok');
  });

  it('stops on a refused token', async () => {
    socket().serverClose(CLOSE.unauthorized, 'unauthorized');
    expect(api.state).toBe('unauthorized');
    api.wake();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(1);
  });
});

const tick = () => vi.advanceTimersByTimeAsync(0);
const subscriptions = () =>
  socket()
    .sent.filter((f) => f.method === 'events.subscribe')
    .map((f) => f.params as { topics: string[] });

describe('subscription', () => {
  it('goes out before the calls of the same tick, once', async () => {
    socket().welcome();
    await tick();
    expect(subscriptions()).toEqual([{ topics: [] }]);
    api.on('session.item', () => {});
    for (const id of ['a', 'b']) void api.call('session.get', { sessionId: id }).catch(() => {});
    await tick();
    expect(socket().methods.slice(1)).toEqual(['events.subscribe', 'session.get', 'session.get']);
    expect(subscriptions().at(-1)).toEqual({ topics: ['session.item'] });
  });

  it('comes first on a new connection too', async () => {
    api.on('session.item', () => {});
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
});
