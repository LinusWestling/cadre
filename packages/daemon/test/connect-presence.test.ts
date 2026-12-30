import { type ConnectChannel, connectProtocol } from '@aieditor/shared';
import { expect, it, vi } from 'vitest';
import type WebSocket from 'ws';
import { type ConnectSocket, startConnect } from '../src/server/connect.ts';
import { RelaySocket } from './support/relaySocket.ts';

const large = (id: number) => JSON.stringify({ id, text: 'a'.repeat(530 * 1024) });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

it('stops on a null credential and restarts on demand', async () => {
  const open = vi.fn(() => new RelaySocket() as unknown as WebSocket);
  let available = false;
  const credentials = vi.fn(async () =>
    available ? { grant: 'grant', peer: 'peer', privateKey: new Uint8Array([1]) } : null,
  );
  const stop = startConnect({ credentials }, vi.fn(), open);
  try {
    await vi.waitFor(() => expect(credentials).toHaveBeenCalledOnce());
    expect(open).not.toHaveBeenCalled();
    // A host with nothing to offer waits for an explicit restart instead of hammering the relay.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(credentials).toHaveBeenCalledOnce();
    available = true;
    stop.restart();
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
  } finally {
    stop();
  }
});

it('rotates ahead of a known grant expiry', async () => {
  const { generateIdentity } = await connectProtocol();
  const [desktop, phone] = await Promise.all([generateIdentity(), generateIdentity()]);
  const raws: RelaySocket[] = [];
  let grant = 0;
  const open = vi.fn(() => {
    const raw = new RelaySocket();
    raws.push(raw);
    return raw as unknown as WebSocket;
  });
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'],
  });
  const stop = startConnect(
    {
      credentials: async () => ({
        grant: `grant-${++grant}`,
        privateKey: desktop.privateKey,
        peer: phone.id,
        expiresAt: Date.now() + 300_000,
      }),
    },
    vi.fn(),
    open,
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(open).toHaveBeenCalledExactlyOnceWith('grant-1');
    raws[0]!.emit('open');
    // The grant keeps a full minute of life, so nothing rotates yet.
    await vi.advanceTimersByTimeAsync(240_000 - 1);
    expect(raws[0]!.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(raws[0]!.terminate).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(250);
    expect(open).toHaveBeenNthCalledWith(2, 'grant-2');
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it('rolls over a short grant promptly instead of backing off', async () => {
  const { generateIdentity } = await connectProtocol();
  const [desktop, phone] = await Promise.all([generateIdentity(), generateIdentity()]);
  const raws: RelaySocket[] = [];
  let grant = 0;
  const open = vi.fn(() => {
    const raw = new RelaySocket();
    raws.push(raw);
    return raw as unknown as WebSocket;
  });
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'],
  });
  const stop = startConnect(
    {
      credentials: async () => ({
        grant: `grant-${++grant}`,
        privateKey: desktop.privateKey,
        peer: phone.id,
        expiresAt: Date.now() + 3000,
      }),
    },
    vi.fn(),
    open,
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    raws[0]!.emit('open');
    // Shorter than the healthy threshold, so nothing renews early and the relay retires it.
    await vi.advanceTimersByTimeAsync(3000);
    raws[0]!.emit('close');
    await vi.advanceTimersByTimeAsync(250);
    expect(open).toHaveBeenNthCalledWith(2, 'grant-2');
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it('never replays queued frames onto the next socket', async () => {
  const { channel, generateIdentity } = await connectProtocol();
  const [desktop, phone] = await Promise.all([generateIdentity(), generateIdentity()]);
  const raws: RelaySocket[] = [];
  const phones: ConnectChannel[] = [];
  let socket: ConnectSocket | undefined;
  const stop = startConnect(
    { credentials: async () => ({ grant: 'grant', privateKey: desktop.privateKey, peer: phone.id }) },
    (accepted) => {
      socket = accepted;
    },
    () => {
      const raw = new RelaySocket();
      raws.push(raw);
      queueMicrotask(() => {
        raw.emit('open');
        const peer = channel({
          side: 'phone',
          privateKey: phone.privateKey,
          peer: desktop.id,
          write: (data) => queueMicrotask(() => raw.emit('message', Buffer.from(data), true)),
          ready: () => {},
          close: vi.fn(),
          message: vi.fn(),
        });
        phones.push(peer);
        raw.deliver = (data) => peer.receive(data);
      });
      return raw as unknown as WebSocket;
    },
  );
  try {
    await vi.waitFor(() => expect(socket).toBeDefined(), { timeout: 5000 });
    const first = raws[0]!;
    first.held = true;
    socket!.send(large(1));
    await tick();
    expect(first.pending.length).toBeGreaterThan(0);
    first.emit('close');
    expect(first.terminate).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(raws).toHaveLength(2), { timeout: 5000 });
    const second = raws[1]!;
    await tick();
    // The frame accepted before the rotation is discarded, never re-sent on the new socket.
    // Only the fresh handshake may appear there, never the queued 530 KiB frame.
    expect(second.pending).toHaveLength(0);
    expect(second.peakBuffered).toBeLessThan(4096);
  } finally {
    stop();
    for (const peer of phones) peer.close();
  }
});

it('rotates a socket that survived a suspended process', async () => {
  const { generateIdentity } = await connectProtocol();
  const [desktop, phone] = await Promise.all([generateIdentity(), generateIdentity()]);
  const raws: RelaySocket[] = [];
  const open = vi.fn(() => {
    const raw = new RelaySocket();
    raws.push(raw);
    return raw as unknown as WebSocket;
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  const stop = startConnect(
    { credentials: async () => ({ grant: 'grant', privateKey: desktop.privateKey, peer: phone.id }) },
    vi.fn(),
    open,
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    raws[0]!.emit('open');
    // The computer slept: the watchdog timer fires far beyond its period.
    clock.mockReturnValue(90_000);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(raws[0]!.terminate).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(250);
    expect(open).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    clock.mockRestore();
    vi.useRealTimers();
  }
});

it('ignores a late grant from before restart and closes the current socket on stop', async () => {
  const grant = (name: string) => ({ grant: name, peer: 'peer', privateKey: new Uint8Array([1]) });
  let resolveFirst!: (result: ReturnType<typeof grant>) => void;
  const first = new Promise<ReturnType<typeof grant>>((resolve) => {
    resolveFirst = resolve;
  });
  const credentials = vi.fn().mockReturnValueOnce(first).mockResolvedValue(grant('current'));
  const socket = new RelaySocket();
  const open = vi.fn(() => socket as unknown as WebSocket);
  const stop = startConnect({ credentials }, vi.fn(), open);
  try {
    stop.restart();
    await vi.waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith('current'));
    resolveFirst(grant('obsolete'));
    await tick();
    await tick();
    expect(open).toHaveBeenCalledExactlyOnceWith('current');
  } finally {
    stop();
  }
  expect(socket.terminate).toHaveBeenCalledOnce();
});
