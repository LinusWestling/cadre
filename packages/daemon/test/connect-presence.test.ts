import { type ConnectChannel, connectProtocol } from '@aieditor/shared';
import { expect, it, onTestFinished, vi } from 'vitest';
import type WebSocket from 'ws';
import { networkKey, watchNetwork } from '../src/modules/remote/network.ts';
import { type ConnectHost, type ConnectSocket, startConnect } from '../src/server/connect.ts';
import { RelaySocket } from './support/relaySocket.ts';

const large = (id: number) => JSON.stringify({ id, text: 'a'.repeat(530 * 1024) });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

it('stops on a null credential and restarts on demand', async () => {
  const open = vi.fn(() => new RelaySocket() as unknown as WebSocket);
  let available = false;
  const credentials = vi.fn(async () => (available ? { grant: 'grant', lifetime: 3_600_000 } : null));
  const stop = startConnect(
    { peer: 'peer', privateKey: new Uint8Array([1]), grant: credentials, renew: vi.fn() },
    vi.fn(),
    open,
  );
  try {
    await vi.waitFor(() => expect(credentials).toHaveBeenCalledOnce());
    expect(open).not.toHaveBeenCalled();
    // A host with nothing to offer waits for an explicit restart instead of hammering the relay.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(credentials).toHaveBeenCalledOnce();
    available = true;
    stop.redial();
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
  } finally {
    stop.stop();
  }
});

async function clocked(over: Partial<ConnectHost> = {}) {
  const { generateIdentity } = await connectProtocol();
  const [desktop, phone] = await Promise.all([generateIdentity(), generateIdentity()]);
  const raws: RelaySocket[] = [];
  const texts: unknown[] = [];
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'],
  });
  const states: string[] = [];
  const host = {
    privateKey: desktop.privateKey,
    peer: phone.id,
    grant: vi.fn(async () => ({ grant: `grant-${raws.length + 1}`, lifetime: 3_600_000 })),
    renew: vi.fn(async (): Promise<number | null> => null),
    state: (state: string) => states.push(state),
    ...over,
  };
  const accept = vi.fn();
  const link = startConnect(host, accept, () => {
    const raw = new RelaySocket();
    const send = raw.send.bind(raw);
    raw.send = (data, options, sent) => {
      if (typeof data !== 'string') return send(data, options, sent);
      texts.push(data);
      sent();
    };
    raws.push(raw);
    return raw as unknown as WebSocket;
  });
  onTestFinished(() => {
    link.stop();
    vi.useRealTimers();
  });
  await vi.advanceTimersByTimeAsync(0);
  raws[0]!.emit('open');
  const answer = () => raws.at(-1)!.emit('message', Buffer.from('pong'), false);
  /** Let time pass with a relay that answers. */
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 5000) {
      const before = texts.length;
      await vi.advanceTimersByTimeAsync(Math.min(left, 5000));
      if (texts.length > before) answer();
    }
  };
  return { link, host, raws, texts, states, pass, answer, accept, desktop, phone };
}

it('renews in place five minutes before the socket would end and keeps it open', async () => {
  const { host, raws, pass } = await clocked();
  await pass(54 * 60_000);
  expect(host.renew).not.toHaveBeenCalled();
  await pass(90_000);
  expect(host.renew).toHaveBeenCalledOnce();
  await pass(55 * 60_000);
  expect(host.renew).toHaveBeenCalledTimes(2);
  expect(raws).toHaveLength(1);
  expect(raws[0]!.terminate).not.toHaveBeenCalled();
});

it('renews again before the end of a paid period that is nearer than the last hour, whatever the clocks say', async () => {
  // The relay's clock has nothing to do with this computer's: only the time since the grant counts.
  const madeAt = 1_000_000_000_000;
  const renew = vi.fn(async () => madeAt + 65 * 60_000);
  const grant = async () => ({ grant: 'g', lifetime: 3_600_000, madeAt });
  const { raws, pass } = await clocked({ renew, grant });
  await pass(55 * 60_000 + 1000);
  expect(renew).toHaveBeenCalledTimes(1);
  // Ten minutes are left, not another hour.
  await pass(4 * 60_000);
  expect(renew).toHaveBeenCalledTimes(1);
  await pass(90_000);
  expect(renew).toHaveBeenCalledTimes(2);
  expect(raws).toHaveLength(1);
});

it('tries a failed renewal again until it works, without touching the socket', async () => {
  const renew = vi.fn(async (): Promise<number | null> => null);
  renew.mockRejectedValueOnce(new Error('503')).mockRejectedValueOnce(new Error('offline'));
  const { raws, pass } = await clocked({ renew });
  await pass(56 * 60_000);
  expect(renew).toHaveBeenCalledTimes(3);
  await pass(50 * 60_000);
  expect(renew).toHaveBeenCalledTimes(3);
  expect(raws).toHaveLength(1);
});

it('dials again when the relay ends a socket that could not be renewed', async () => {
  const { raws, pass, states } = await clocked({
    renew: vi.fn(async () => {
      throw new Error('503');
    }),
  });
  await pass(60 * 60_000);
  raws[0]!.emit('close');
  await vi.advanceTimersByTimeAsync(200);
  expect(raws).toHaveLength(2);
  expect(states).not.toContain('offline');
});

it('sends a text ping and replaces a socket that does not answer within ten seconds', async () => {
  const { raws, texts, answer } = await clocked();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(texts).toEqual(['ping']);
  answer();
  await vi.advanceTimersByTimeAsync(29_999);
  expect(texts).toEqual(['ping', 'ping']);
  expect(raws[0]!.terminate).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(raws[0]!.terminate).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(200);
  expect(raws).toHaveLength(2);
});

it('waits longer for the pong while its own data is still leaving, but not for ever', async () => {
  const { raws, accept, desktop, phone } = await clocked();
  const raw = raws[0]!;
  const { channel } = await connectProtocol();
  const other = channel({
    side: 'phone',
    privateKey: phone.privateKey,
    peer: desktop.id,
    write: (data) => queueMicrotask(() => raw.emit('message', Buffer.from(data), true)),
    ready: () => {},
    message: () => {},
    close: () => {},
  });
  raw.deliver = (data) => other.receive(data);
  // The handshake needs real turns of the loop, not time.
  while (!accept.mock.calls.length) await new Promise((resolve) => setImmediate(resolve));
  const socket = accept.mock.calls[0]![0] as ConnectSocket;
  const busy = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      socket.send('{"type":"event"}');
      await vi.advanceTimersByTimeAsync(1000);
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  await busy(35);
  expect(raw.terminate).not.toHaveBeenCalled();
  await busy(20);
  expect(raw.terminate).not.toHaveBeenCalled();
  await busy(10);
  expect(raw.terminate).toHaveBeenCalledOnce();
  other.close();
});

it.each<[string, (raw: RelaySocket) => void]>([
  ['an unasked pong', (raw) => raw.emit('message', Buffer.from('pong'), false)],
  ['another text', (raw) => raw.emit('message', Buffer.from('{}'), false)],
  ['a ping frame', (raw) => raw.emit('ping', Buffer.alloc(0))],
  ['a pong frame', (raw) => raw.emit('pong', Buffer.alloc(0))],
])('closes on %s', async (_name, send) => {
  const { raws } = await clocked();
  send(raws[0]!);
  expect(raws[0]!.terminate).toHaveBeenCalledOnce();
});

it('tries again about a second after the relay says 409, without calling that offline', async () => {
  const { raws, states } = await clocked();
  await vi.advanceTimersByTimeAsync(6000);
  raws[0]!.emit('close');
  for (let i = 1; i <= 4; i++) {
    await vi.advanceTimersByTimeAsync(1000);
    expect(raws).toHaveLength(i + 1);
    raws[i]!.emit('unexpected-response', {}, { statusCode: 409 });
  }
  expect(states).not.toContain('offline');
});

it('never replays queued frames onto the next socket', async () => {
  const { channel, generateIdentity } = await connectProtocol();
  const [desktop, phone] = await Promise.all([generateIdentity(), generateIdentity()]);
  const raws: RelaySocket[] = [];
  const phones: ConnectChannel[] = [];
  let socket: ConnectSocket | undefined;
  const stop = startConnect(
    {
      privateKey: desktop.privateKey,
      peer: phone.id,
      grant: async () => ({ grant: 'grant', lifetime: 3_600_000 }),
      renew: vi.fn(),
    },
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
    stop.stop();
    for (const peer of phones) peer.close();
  }
});

it('notices another address and a computer that slept, but not link-local noise', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  let key = 'en0 192.168.1.2';
  const changed = vi.fn();
  const stop = watchNetwork(changed, () => key);
  try {
    await vi.advanceTimersByTimeAsync(10_000);
    expect(changed).not.toHaveBeenCalled();
    key = 'en0 10.0.0.7';
    await vi.advanceTimersByTimeAsync(2500);
    expect(changed).toHaveBeenCalledTimes(1);
    key = '';
    await vi.advanceTimersByTimeAsync(10_000);
    expect(changed).toHaveBeenCalledTimes(1);
    key = 'en0 10.0.0.7';
    await vi.advanceTimersByTimeAsync(2500);
    expect(changed).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + 3_600_000);
    await vi.advanceTimersByTimeAsync(2500);
    expect(changed).toHaveBeenCalledTimes(3);
  } finally {
    stop();
    vi.useRealTimers();
  }
  const address = (value: string, internal = false) => ({ address: value, internal }) as never;
  expect(
    networkKey({
      lo0: [address('127.0.0.1', true)],
      awdl0: [address('fe80::1')],
      en1: [address('169.254.3.4')],
      en0: [address('192.168.1.2'), address('2001:db8::2')],
    }),
  ).toBe('en0 192.168.1.2\nen0 2001:db8::2');
});

it('ignores a late grant from before restart and closes the current socket on stop', async () => {
  const grant = (name: string) => ({ grant: name, lifetime: 3_600_000 });
  let resolveFirst!: (result: ReturnType<typeof grant>) => void;
  const first = new Promise<ReturnType<typeof grant>>((resolve) => {
    resolveFirst = resolve;
  });
  const credentials = vi.fn().mockReturnValueOnce(first).mockResolvedValue(grant('current'));
  const socket = new RelaySocket();
  const open = vi.fn(() => socket as unknown as WebSocket);
  const stop = startConnect(
    { peer: 'peer', privateKey: new Uint8Array([1]), grant: credentials, renew: vi.fn() },
    vi.fn(),
    open,
  );
  try {
    stop.redial();
    await vi.waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith('current'));
    resolveFirst(grant('obsolete'));
    await tick();
    await tick();
    expect(open).toHaveBeenCalledExactlyOnceWith('current');
  } finally {
    stop.stop();
  }
  expect(socket.terminate).toHaveBeenCalledOnce();
});
