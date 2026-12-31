import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { type ConnectChannel, channel, generateIdentity } from './connect.ts';
import { connectReplyTravel } from './connectContent.ts';
import { ConnectPacer } from './connectPace.ts';

async function pair(wrong?: 'phone' | 'desktop', drain?: () => Promise<void>, pacer?: ConnectPacer) {
  const d = await generateIdentity();
  const p = await generateIdentity();
  const stranger = await generateIdentity();
  const desktopReady = vi.fn(),
    phoneReady = vi.fn(),
    closed = vi.fn();
  const desktopMessage = vi.fn(),
    phoneMessage = vi.fn();
  const wire: Uint8Array[] = [];
  let phone: ConnectChannel;
  const desktop = channel({
    side: 'desktop',
    privateKey: d.privateKey,
    peer: wrong === 'phone' ? stranger.id : p.id,
    ready: desktopReady,
    close: closed,
    drain,
    pacer,
    message: desktopMessage,
    write: (data) => {
      wire.push(data.slice());
      queueMicrotask(() => phone.receive(data.slice()));
    },
  });
  phone = channel({
    side: 'phone',
    privateKey: p.privateKey,
    peer: wrong === 'desktop' ? stranger.id : d.id,
    ready: phoneReady,
    close: closed,
    message: phoneMessage,
    write: (data) => queueMicrotask(() => desktop.receive(data.slice())),
  });
  await vi.waitFor(() => {
    if (wrong) expect(closed).toHaveBeenCalled();
    else {
      expect(desktopReady).toHaveBeenCalledOnce();
      expect(phoneReady).toHaveBeenCalledOnce();
    }
  });
  return { desktop, phone, closed, desktopMessage, phoneMessage, wire };
}

describe('Connect secure stream', () => {
  it.each(['phone', 'desktop'] as const)(
    'rejects a substituted %s before accepting messages',
    async (side) => {
      const p = await pair(side);
      expect(p.phoneMessage).not.toHaveBeenCalled();
      expect(p.desktopMessage).not.toHaveBeenCalled();
      p.phone.close();
      p.desktop.close();
    },
  );

  it('batches encrypted messages, reassembles large records, rejects replay and closes once', async () => {
    const p = await pair();
    p.wire.length = 0;
    const secret = JSON.stringify({ text: 'private conversation' });
    for (let i = 0; i < 32; i++) p.desktop.send(secret);
    const large = JSON.stringify({ text: '👋'.repeat(100000) });
    p.phone.send(large);
    await vi.waitFor(() => {
      expect(p.phoneMessage).toHaveBeenCalledTimes(32);
      expect(p.desktopMessage).toHaveBeenCalledWith(large);
    });
    expect(p.wire).toHaveLength(1);
    expect(Buffer.from(p.wire[0] ?? []).toString()).not.toContain('private');
    p.phone.receive(p.wire[0]?.slice() ?? new Uint8Array());
    await vi.waitFor(() => expect(p.closed).toHaveBeenCalledOnce());
    p.phone.close();
    expect(p.closed).toHaveBeenCalledOnce();
    p.desktop.close();
  });

  it('isolates and compresses a large snapshot before encryption, preserving order', async () => {
    const p = await pair();
    p.wire.length = 0;
    const snapshot = JSON.stringify({
      type: 'res',
      ok: true,
      result: Array(2000).fill({ index: 'clean', worktree: 'modified' }),
    });
    p.desktop.send(snapshot, connectReplyTravel('git.status'));
    p.desktop.send('{"id":2}');
    await vi.waitFor(() => expect(p.phoneMessage.mock.calls).toEqual([[snapshot], ['{"id":2}']]));
    expect(p.wire).toHaveLength(2);
    expect(p.wire[0]?.length).toBeLessThan(4200);
    p.phone.close();
    p.desktop.close();
  });

  it('contains an asynchronous final transport failure and closes once', async () => {
    const drain = vi.fn(async () => {
      throw new Error('drain failed');
    });
    const p = await pair(undefined, drain);
    try {
      expect(() => p.desktop.end(4410)).not.toThrow();
      await vi.waitFor(() => expect(p.closed).toHaveBeenCalledWith(undefined));
      expect(drain).toHaveBeenCalledOnce();
      p.desktop.close();
      expect(p.closed.mock.calls.filter(([code]) => code === undefined)).toHaveLength(1);
    } finally {
      p.desktop.close();
      p.phone.close();
    }
  });

  it.each([undefined, 'retry in 30s'])('accepts a legacy or extended close frame (%s)', async (reason) => {
    const p = await pair();
    try {
      p.desktop.end(4429, undefined, reason);
      const args = reason === undefined ? [4429] : [4429, reason];
      await vi.waitFor(() => expect(p.closed).toHaveBeenCalledWith(...args));
      expect(p.phoneMessage).not.toHaveBeenCalled();
    } finally {
      p.desktop.close();
      p.phone.close();
    }
  });

  it('cuts large packets into paced socket messages the relay accepts', async () => {
    const pacer = new ConnectPacer();
    const ready = vi.spyOn(pacer, 'ready');
    const p = await pair(undefined, undefined, pacer);
    p.wire.length = 0;
    const large = JSON.stringify({ text: randomBytes(600_000).toString('base64') });
    p.desktop.send(large);
    p.desktop.send('{"id":2}');
    await vi.waitFor(() => expect(p.phoneMessage.mock.calls).toEqual([[large], ['{"id":2}']]));
    expect(Math.max(...p.wire.map((m) => m.length))).toBe(65537);
    expect(ready).toHaveBeenCalledTimes(p.wire.length);
    p.phone.close();
    p.desktop.close();
  });
});

it('measures a growing text stream and restores replacements after an edit or a change of chat', async () => {
  const p = await pair();
  p.wire.length = 0;
  let bytes = 0;
  const expected: string[] = [];
  for (let seq = 1; seq <= 100; seq++) {
    const json = JSON.stringify({
      type: 'event',
      topic: 'session.item',
      seq,
      data: {
        sessionId: seq === 99 ? 'other' : 'chat',
        op: 'replace',
        item: { kind: 'agent', id: 'a', text: (seq < 70 ? 'a' : 'b').repeat(120 * seq) },
      },
    });
    expected.push(json);
    bytes += new TextEncoder().encode(json).length;
    p.desktop.send(json);
  }
  await vi.waitFor(() => expect(p.phoneMessage.mock.calls.map((c) => c[0])).toEqual(expected));
  const size = p.wire.reduce((n, f) => n + f.length, 0);
  expect(size).toBeLessThan(bytes / 8);
  expect(p.wire.length).toBeLessThanOrEqual(5);
  console.info(
    'Synthetic growing text (messages, bytes), raw and encrypted',
    100,
    bytes,
    p.wire.length,
    size,
  );
  p.desktop.close();
  p.phone.close();
});
