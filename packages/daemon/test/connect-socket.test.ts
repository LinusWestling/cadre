import { CLOSE, type ConnectChannel, connectProtocol, type RpcResponse } from '@aieditor/shared';
import { expect, it, vi } from 'vitest';
import type WebSocket from 'ws';
import { type ConnectSocket, startConnect } from '../src/server/connect.ts';
import { RelaySocket } from './support/relaySocket.ts';

async function pair() {
  const { channel, generateIdentity } = await connectProtocol();
  const [desktop, phoneIdentity] = await Promise.all([generateIdentity(), generateIdentity()]);
  const raw = new RelaySocket();
  const history: unknown[] = [];
  raw.once('close', () => history.push('terminated'));
  const close = vi.fn((...args: unknown[]) => history.push(['close', ...args]));
  let socket: ConnectSocket | undefined;
  let phone: ConnectChannel | undefined;
  const phoneReady = vi.fn();
  const link = startConnect(
    {
      privateKey: desktop.privateKey,
      peer: phoneIdentity.id,
      grant: async () => ({ grant: 'test', lifetime: 3_600_000 }),
      renew: vi.fn(),
    },
    (accepted) => {
      socket = accepted;
    },
    () => {
      queueMicrotask(() => {
        raw.emit('open');
        phone = channel({
          side: 'phone',
          privateKey: phoneIdentity.privateKey,
          peer: desktop.id,
          write: (data) => queueMicrotask(() => raw.emit('message', Buffer.from(data), true)),
          ready: phoneReady,
          message: (json) => history.push(JSON.parse(json)),
          close,
        });
        raw.deliver = (data) => phone?.receive(data);
      });
      return raw as unknown as WebSocket;
    },
  );
  const stop = () => link.stop();
  const cleanup = () => {
    stop();
    phone?.close();
    vi.useRealTimers();
  };
  try {
    await vi.waitFor(() => {
      expect(socket).toBeDefined();
      expect(phoneReady).toHaveBeenCalledOnce();
    });
    if (!socket) throw new Error('Connect socket was not accepted');
    raw.held = true;
    return { socket, raw, close, history, cleanup, stop };
  } catch (error) {
    cleanup();
    throw error;
  }
}

const large = (id: number) => JSON.stringify({ id, text: 'a'.repeat(530 * 1024) });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const receipt: RpcResponse = { type: 'res', id: 1, ok: true, result: {} };

it('drains two permitted responses asynchronously while keeping raw buffering under 1 MiB', async () => {
  const { socket, raw, history, cleanup } = await pair();
  try {
    socket.send(large(1));
    socket.send(large(2));
    await tick();
    expect(raw.terminate).not.toHaveBeenCalled();
    raw.drain();
    await vi.waitFor(() => expect(history).toHaveLength(2));
    expect(history).toEqual([JSON.parse(large(1)), JSON.parse(large(2))]);
    expect(raw.peakBuffered).toBeLessThanOrEqual(1024 * 1024);
  } finally {
    cleanup();
  }
});

it.each(['drain', 'stop'] as const)(
  'waits for existing raw buffering with no send pending (%s)',
  async (by) => {
    const { socket, raw, history, cleanup, stop } = await pair();
    try {
      vi.useFakeTimers();
      raw.bufferedAmount = 1024 * 1024 - 1024;
      socket.send(large(1));
      await vi.advanceTimersByTimeAsync(20);
      expect(raw.pending).toHaveLength(0);
      expect(raw.terminate).not.toHaveBeenCalled();
      if (by === 'stop') {
        stop();
        expect(vi.getTimerCount()).toBe(0);
        raw.bufferedAmount = 0;
        await vi.advanceTimersByTimeAsync(8000);
        expect(raw.pending).toHaveLength(0);
        expect(history).toEqual(['terminated']);
      } else {
        raw.bufferedAmount = 0;
        raw.drain();
        await vi.advanceTimersByTimeAsync(100);
        expect(history).toEqual([JSON.parse(large(1))]);
        expect(raw.peakBuffered).toBeLessThanOrEqual(1024 * 1024);
      }
    } finally {
      cleanup();
    }
  },
);

it('drops a stalled socket once 48 MiB of ordered traffic waits', async () => {
  const { socket, raw, history, cleanup } = await pair();
  const large = (id: number) => JSON.stringify({ id, text: 'a'.repeat(3 * 1024 * 1024) });
  try {
    for (let id = 0; id < 15; id++) socket.send(large(id));
    await tick();
    expect(raw.terminate).not.toHaveBeenCalled();
    expect(raw.pending.length).toBeGreaterThan(0);
    for (let id = 15; id < 18; id++) socket.send(large(id));
    expect(raw.terminate).toHaveBeenCalledOnce();
    raw.drain();
    expect(history).toEqual(['terminated']);
  } finally {
    cleanup();
  }
});

it('delivers the unpair receipt and authenticated close before terminating the relay socket', async () => {
  const { socket, raw, history, cleanup } = await pair();
  try {
    socket.send('{"discard":true}');
    socket.endWithReply(CLOSE.revoked, receipt);
    expect(raw.terminate).not.toHaveBeenCalled();
    raw.drain();
    await vi.waitFor(() => expect(history).toEqual([receipt, ['close', CLOSE.revoked], 'terminated']));
  } finally {
    cleanup();
  }
});

it('finishes the encrypted packet already in flight and discards later queued responses on unpair', async () => {
  const { socket, raw, history, cleanup } = await pair();
  try {
    socket.send(large(1));
    await tick();
    expect(raw.pending.length).toBeGreaterThan(0);
    socket.send(large(2));
    socket.endWithReply(CLOSE.revoked, receipt);
    socket.send(large(3));
    raw.drain();
    await vi.waitFor(() => expect(history).toHaveLength(4));
    expect(history).toEqual([JSON.parse(large(1)), receipt, ['close', CLOSE.revoked], 'terminated']);
  } finally {
    cleanup();
  }
});

it('drops a stalled write even when the queue stays under its byte limit', async () => {
  const { socket, raw, cleanup, stop } = await pair();
  try {
    vi.useFakeTimers();
    socket.send(large(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(raw.pending.length).toBeGreaterThan(0);
    expect(raw.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(8000);
    expect(raw.terminate).toHaveBeenCalledOnce();
    stop();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    cleanup();
  }
});

it.each([
  [CLOSE.unauthorized, 'hello timeout'],
  [CLOSE.rateLimited, 'retry in 30s'],
] as const)('delivers the encrypted reason for close %i', async (code, reason) => {
  const { socket, raw, close, cleanup } = await pair();
  try {
    socket.close(code, reason);
    raw.drain();
    await vi.waitFor(() => expect(close).toHaveBeenCalledWith(code, reason));
  } finally {
    cleanup();
  }
});

it.each(['close', 'endWithReply'] as const)(
  'contains a synchronous raw send failure in %s',
  async (method) => {
    const { socket, raw, cleanup } = await pair();
    try {
      raw.fail = true;
      expect(() => {
        if (method === 'close') socket.close(CLOSE.revoked);
        else socket.endWithReply(CLOSE.revoked, receipt);
      }).not.toThrow();
      await vi.waitFor(() => expect(raw.terminate).toHaveBeenCalledOnce());
    } finally {
      cleanup();
    }
  },
);

it.each(['callback error', 'socket error', 'shutdown', 'timeout'] as const)(
  'terminates a pending final send on %s and ignores a late completion',
  async (interruption) => {
    const { socket, raw, history, cleanup, stop } = await pair();
    try {
      vi.useFakeTimers();
      socket.endWithReply(CLOSE.revoked, receipt);
      await vi.advanceTimersByTimeAsync(0);
      const [complete] = raw.pending;
      expect(complete).toBeDefined();
      expect(raw.terminate).not.toHaveBeenCalled();
      switch (interruption) {
        case 'callback error':
          complete?.(new Error('send failed'));
          break;
        case 'socket error':
          raw.emit('error', new Error('connection lost'));
          break;
        case 'shutdown':
          stop();
          break;
        case 'timeout':
          await vi.advanceTimersByTimeAsync(500);
          break;
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(raw.terminate).toHaveBeenCalledOnce();
      complete?.();
      expect(history).toEqual(['terminated']);
    } finally {
      cleanup();
    }
  },
);
