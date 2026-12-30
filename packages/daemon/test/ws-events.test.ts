import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ChatItem, EventMap, SessionSummary, ToolCall } from '@aieditor/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventQueue, FLUSH_MS, type OutEvent } from '../src/server/eventQueue.ts';
import { WsServer } from '../src/server/ws.ts';
import { TEST_TOKEN, testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { connect, type Frame } from './support/ws.ts';

const item = (sessionId: string, id: string, text: string, op: 'append' | 'replace' = 'replace') => ({
  sessionId,
  op,
  item: { kind: 'agent', id, at: '2026-01-01T00:00:00.000Z', text } satisfies ChatItem,
});
const summary = (id: string, statusLine: string) => ({ id, statusLine }) as SessionSummary;
const call = (sessionId: string, id: string, output: string) => ({ id, sessionId, output }) as ToolCall;

describe('the event queue of a phone', () => {
  let seq = 0;
  const ev = <T extends OutEvent['topic']>(topic: T, data: EventMap[T]) => {
    seq += 1;
    return { topic, data, seq } as OutEvent;
  };
  const queue = (maxHeld?: number) => {
    const sent: OutEvent[] = [];
    return { sent, q: new EventQueue((e) => sent.push(e), maxHeld) };
  };
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends the first event at once, then the latest of each at most every FLUSH_MS', () => {
    const { q, sent } = queue();
    const text = () => sent.map((e) => (e.topic === 'session.item' ? e.data.item : e.data));
    q.push(ev('session.item', item('s', 'a', '1', 'append')));
    expect(text()).toMatchObject([{ text: '1' }]);

    q.push(ev('session.item', item('s', 'a', '2')));
    q.push(ev('session.updated', summary('s', 'x')));
    q.push(ev('toolcall.updated', call('s', 'a', 'o1')));
    q.push(ev('session.item', item('t', 'a', 'other session')));
    q.push(ev('toolcall.updated', call('s', 'a', 'o2')));
    q.push(ev('session.updated', summary('s', 'y')));
    q.push(ev('session.item', item('s', 'a', '3')));
    vi.advanceTimersByTime(FLUSH_MS - 1);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(text().slice(1)).toMatchObject([
      { text: '3' },
      { statusLine: 'y' },
      { output: 'o2' },
      { text: 'other session' },
    ]);

    // Still busy: the next one waits for its turn. After a quiet period the first goes out at once again.
    q.push(ev('session.item', item('s', 'a', '4')));
    expect(sent).toHaveLength(5);
    vi.advanceTimersByTime(FLUSH_MS);
    expect(sent).toHaveLength(6);
    vi.advanceTimersByTime(FLUSH_MS);
    expect(vi.getTimerCount()).toBe(0);
    q.push(ev('session.item', item('s', 'a', '5')));
    expect(sent).toHaveLength(7);
  });

  it('flushes at maxHeld distinct keys in first-seen order, counting replacements only once', () => {
    const { q, sent } = queue(3);
    const first = ev('session.item', item('s', 'first', 'now'));
    q.push(first);
    q.push(ev('session.item', item('s', 'a', '1')));
    const b = ev('session.item', item('s', 'b', '2'));
    q.push(b);
    const latestA = ev('session.item', item('s', 'a', '3'));
    q.push(latestA);
    expect(sent).toEqual([first]);
    const c = ev('session.item', item('s', 'c', '4'));
    q.push(c);
    expect(sent).toEqual([first, latestA, b, c]);
    vi.advanceTimersByTime(FLUSH_MS);
    expect(sent).toHaveLength(4);
  });

  it('holds only the latest full task snapshot while a phone is catching up', () => {
    const { q, sent } = queue();
    q.push(ev('session.updated', summary('s', '1')));
    q.push(ev('session.tasksChanged', { active: [], archived: [] }));
    const latest = ev('session.tasksChanged', { active: [], archived: [] });
    q.push(latest);
    q.flush();
    expect(sent).toHaveLength(2);
    expect(sent.at(-1)).toBe(latest);
  });

  it('keeps `append` for an item whose first event was held', () => {
    const { q, sent } = queue();
    q.push(ev('session.item', item('s', 'a', '1', 'append')));
    q.push(ev('session.item', item('s', 'a', '2')));
    q.push(ev('session.item', item('s', 'b', '1', 'append')));
    q.push(ev('session.item', item('s', 'b', '2')));
    q.push(ev('session.item', item('s', 'b', '3')));
    q.flush();
    expect(sent.slice(1).map((e) => e.data)).toEqual([item('s', 'a', '2'), item('s', 'b', '3', 'append')]);
  });

  it('sends what is held before any other event', () => {
    const { q, sent } = queue();
    q.push(ev('session.updated', summary('s', '1')));
    q.push(ev('session.updated', summary('s', '2')));
    q.push(ev('session.removed', { sessionId: 's' }));
    expect(sent.map((e) => e.topic)).toEqual(['session.updated', 'session.updated', 'session.removed']);
    vi.advanceTimersByTime(FLUSH_MS * 2);
    expect(sent).toHaveLength(3);
  });

  it('stops its timer, drops what is held and takes no more once the client is gone', () => {
    const { q, sent } = queue();
    q.push(ev('session.updated', summary('s', '1')));
    q.push(ev('session.updated', summary('s', '2')));
    expect(vi.getTimerCount()).toBe(1);
    q.stop();
    q.push(ev('session.updated', summary('s', '3')));
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(FLUSH_MS * 2);
    expect(sent).toHaveLength(1);
  });
});

describe('events over the WebSocket', () => {
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  async function server() {
    const { ctx, router, bus } = await testContext();
    ctx.auth.devices = {
      ...ctx.auth.devices,
      has: (id) => id === 'd',
      verify: async (token) => (token === 'phone' ? { deviceId: 'd' } : null),
    };
    const ws = new WsServer({
      router,
      bus,
      log: ctx.log,
      auth: ctx.auth,
      desktopToken: TEST_TOKEN,
      appInfo: () => ({}) as never,
    });
    const http = createServer();
    http.on('upgrade', (req, socket, head) => ws.handleUpgrade(req, socket, head));
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    cleanups.push(async () => {
      ws.close();
      http.close();
      // So that none of them closes during the next test.
      await eventually(() => ws.clientCount === 0, { what: 'every client to be gone' });
    });
    const { port } = http.address() as AddressInfo;
    ctx.auth.policy.allowLoopback(port);
    const join = async (token: string) => {
      const c = await connect(`http://127.0.0.1:${port}`, { token });
      await c.next();
      // Every frame in the order it came in.
      const log: Frame[] = [];
      c.ws.on('message', (raw) => log.push(JSON.parse(raw.toString())));
      return { ...c, log };
    };
    return { ws, bus, router, phone: () => join('phone'), desk: () => join(TEST_TOKEN) };
  }
  it('dispatches a large phone prompt once, only after the last part on the same connection', async () => {
    const { router, phone } = await server();
    const seen = vi.fn();
    router.register('session.prompt', (p) => {
      seen(p);
      return null;
    });
    const params = {
      sessionId: 's',
      text: 'fix',
      images: Array.from({ length: 5 }, () => ({ mimeType: 'image/jpeg', data: 'A'.repeat(300000) })),
    };
    const request = JSON.stringify({ type: 'req', id: 74, method: 'session.prompt', params });
    const first = await phone();
    first.send({ type: 'part', data: request.slice(0, 100000), more: true });
    first.close();
    const next = await phone();
    for (let i = 0; i < request.length; i += 100000)
      next.send({ type: 'part', data: request.slice(i, i + 100000), more: i + 100000 < request.length });
    expect(await next.next(1500)).toMatchObject({ id: 74, ok: true });
    expect(seen).toHaveBeenCalledExactlyOnceWith(params);
    next.send({ type: 'part', data: 'x'.repeat(100000), more: true });
    next.send({ type: 'req', id: 75, method: 'session.prompt', params });
    expect((await next.closed).code).toBe(4400);
  });
  const data = (frames: Frame[]) => frames.filter((f) => f.type === 'event').map((f) => f.data);

  it('sends session.item and toolcall.updated of the listed sessions only, until the next subscribe', async () => {
    const { bus, desk } = await server();
    const c = await desk();
    const topics = ['session.item', 'toolcall.updated', 'session.updated'];
    const emit = async () => {
      c.log.length = 0;
      for (const s of ['s1', 's2']) {
        bus.emit('session.item', item(s, 'a', s));
        bus.emit('toolcall.updated', call(s, 'a', s));
        bus.emit('session.updated', summary(s, s));
      }
      await c.call('no.such.method');
      return c.log.flatMap((f) => {
        const d = f.data as { sessionId?: string; id?: string };
        return f.type === 'event' ? [`${f.topic} ${d.sessionId ?? d.id}`] : [];
      });
    };
    const all = topics.flatMap((t) => [`${t} s1`, `${t} s2`]).sort();

    expect((await c.call('events.subscribe', { topics, sessions: ['s1', 7] })).result).toEqual({ topics });
    expect((await emit()).sort()).toEqual(
      all.filter((e) => e.startsWith('session.updated') || e.endsWith('s1')),
    );
    await c.call('events.subscribe', { topics, sessions: ['s2'] });
    expect((await emit()).sort()).toEqual(
      all.filter((e) => e.startsWith('session.updated') || e.endsWith('s2')),
    );
    await c.call('events.subscribe', { topics, sessions: [] });
    expect(await emit()).toEqual(['session.updated s1', 'session.updated s2']);
    await c.call('events.subscribe', { topics });
    expect((await emit()).sort()).toEqual(all);
    const many = Array.from({ length: 65 }, (_, i) => `s${i + 2}`);
    await c.call('events.subscribe', { topics: ['session.item'], sessions: [...many.slice(1), 's1'] });
    expect(await emit()).toEqual([]);
  });

  it('holds updates back for a phone, not for the desktop, and sends them before an answer', async () => {
    const { bus, router, phone, desk } = await server();
    const [p, d] = [await phone(), await desk()];
    for (const c of [p, d]) {
      await c.call('events.subscribe', { topics: ['session.item', 'session.updated', 'session.removed'] });
      c.log.length = 0;
    }
    // The answer is made after the last update, as session.get does.
    vi.spyOn(router, 'dispatch').mockImplementation(async () => {
      for (const text of ['1', '2', '3']) bus.emit('session.item', item('s', 'a', text));
      return { ok: true, result: null };
    });
    await p.call('session.get');
    expect(p.log.map((f) => f.type)).toEqual(['event', 'event', 'res']);
    expect(data(p.log)).toEqual([item('s', 'a', '1'), item('s', 'a', '3')]);
    await eventually(() => d.log.length === 3, { what: 'every update on the desktop' });
    expect(data(d.log)).toEqual(['1', '2', '3'].map((t) => item('s', 'a', t)));

    p.log.length = 0;
    bus.emit('session.updated', summary('s', 'x'));
    bus.emit('session.updated', summary('s', 'y'));
    bus.emit('session.removed', { sessionId: 's' });
    await p.event('session.removed');
    await new Promise((resolve) => setTimeout(resolve, FLUSH_MS + 50));
    expect(p.log.at(-1)?.topic).toBe('session.removed');
    expect(p.log.at(-2)?.data).toEqual(summary('s', 'y'));
  });

  it('stops the queue of a phone that disconnects, and of every phone on close', async () => {
    const stop = vi.spyOn(EventQueue.prototype, 'stop');
    const { ws, phone } = await server();
    const [a, b] = [await phone(), await phone()];
    a.close();
    await eventually(() => ws.clientCount === 1, { what: 'the first phone to be gone' });
    expect(stop).toHaveBeenCalledTimes(1);
    ws.close();
    expect(stop).toHaveBeenCalledTimes(2);
    await b.closed;
  });
});
