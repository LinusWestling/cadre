import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { connectReplyTravel, connectRequestTravel } from './connectContent.ts';
import { CONNECT_MESSAGE_MAX, ConnectFrames } from './connectFrames.ts';

const bulk = { lane: 'bulk' } as const;

/** A desktop sender wired to a phone receiver. `hold` keeps packets until `release`. */
function link(hold = false) {
  const packets: Uint8Array[] = [];
  const got: string[] = [];
  const failed = vi.fn();
  const waiting: (() => void)[] = [];
  let holding = hold;
  const phone = new ConnectFrames(
    true,
    () => {},
    (json) => got.push(json),
    failed,
  );
  const desktop = new ConnectFrames(
    false,
    async (packet) => {
      if (holding) await new Promise<void>((resolve) => waiting.push(resolve));
      packets.push(packet);
      phone.receive(packet.slice());
    },
    () => {},
    failed,
  );
  return {
    desktop,
    phone,
    packets,
    got,
    failed,
    flags: () => packets.map((p) => p[4]),
    release() {
      holding = false;
      for (const go of waiting.splice(0)) go();
    },
  };
}

const res = (id: number, result: unknown) => JSON.stringify({ type: 'res', id, ok: true, result });
const event = (seq: number) => JSON.stringify({ type: 'event', topic: 'session.updated', seq, data: {} });
const noise = (bytes: number) => randomBytes(bytes).toString('base64');

function packet(flag: number, payload: Uint8Array) {
  const out = Buffer.alloc(5 + payload.length);
  out.writeUInt32BE(1 + payload.length);
  out[4] = flag;
  out.set(payload, 5);
  return out;
}
function fragment(id: number, last: number, chunk: Uint8Array) {
  const head = Buffer.alloc(5);
  head.writeUInt32BE(id);
  head[4] = last;
  return packet(2, Buffer.concat([head, chunk]));
}
function zipped(json: string, pad = 4096) {
  const gz = gzipSync(json);
  const payload = Buffer.alloc(Math.ceil((4 + gz.length) / pad) * pad);
  payload.writeUInt32BE(gz.length);
  payload.set(gz, 4);
  return payload;
}

describe('lanes', () => {
  it('sends waiting ordered packets before the next fragment', async () => {
    const l = link(true);
    const file = res(1, noise(300_000));
    l.desktop.send(file, bulk);
    await vi.waitFor(() => expect(l.failed).not.toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 5));
    l.desktop.send(event(1));
    l.desktop.send(event(2));
    l.release();
    await vi.waitFor(() => expect(l.got).toHaveLength(3));
    // The fragment already on its way, then the events, then the rest of the file.
    expect(l.got).toEqual([event(1), event(2), file]);
    expect(l.flags().slice(0, 3)).toEqual([2, 0, 2]);
    expect(Math.max(...l.packets.map((p) => p.length))).toBeLessThanOrEqual(32 * 1024 + 10);
  });

  it('never lets a newer event overtake a large transcript, compressed or not', async () => {
    const l = link();
    const transcript = res(1, { items: Array(40_000).fill({ kind: 'agent', text: 'same words' }) });
    const dense = res(2, noise(3_000_000));
    l.desktop.send(event(1));
    l.desktop.send(transcript, connectReplyTravel('session.get'));
    l.desktop.send(event(2));
    l.desktop.send(dense, connectReplyTravel('session.get'));
    l.desktop.send(event(3));
    await vi.waitFor(() => expect(l.got).toHaveLength(5));
    expect(l.got).toEqual([event(1), transcript, event(2), dense, event(3)]);
    expect(l.flags()).toContain(1);
    expect(l.flags()).not.toContain(2);
  });

  it('takes turns between at most four files', async () => {
    const l = link();
    const files = Array.from({ length: 6 }, (_, i) => res(i, noise(i === 0 ? 900_000 : 40_000)));
    for (const f of files) l.desktop.send(f, bulk);
    await vi.waitFor(() => expect(l.got).toHaveLength(6));
    expect(l.got.at(-1)).toBe(files[0]);
    expect(new Set(l.got)).toEqual(new Set(files));
    expect(l.failed).not.toHaveBeenCalled();
  });

  it('keeps Stop behind the prompt with an image it belongs to, and lets other chats pass', async () => {
    const got: string[] = [];
    const desktop = new ConnectFrames(
      false,
      () => {},
      (json) => got.push(json),
      vi.fn(),
    );
    const phone = new ConnectFrames(
      true,
      (p) => desktop.receive(p.slice()),
      () => {},
      vi.fn(),
    );
    const send = (id: number, method: string, params: object) => {
      const json = JSON.stringify({ type: 'req', id, method, params });
      phone.send(json, connectRequestTravel(method, params));
      return json;
    };
    const image = { mimeType: 'image/png', data: noise(500_000) };
    const prompt = send(1, 'session.prompt', { sessionId: 'a', text: 'look', images: [image] });
    const stop = send(2, 'session.cancel', { sessionId: 'a' });
    const other = send(3, 'session.cancel', { sessionId: 'b' });
    await vi.waitFor(() => expect(got).toHaveLength(3));
    expect(got).toEqual([other, prompt, stop]);
  });

  it('puts only listed replies in the bulk lane or through gzip', () => {
    expect(connectReplyTravel('session.get')).toEqual({ lane: 'ordered', compress: true });
    expect(connectReplyTravel('git.trackedDiff')).toEqual({ lane: 'bulk', compress: true });
    expect(connectReplyTravel('session.fileData', { mimeType: 'text/plain; charset=utf-8' }).compress).toBe(
      true,
    );
    expect(connectReplyTravel('session.fileData', { mimeType: 'image/png' })).toEqual({ lane: 'bulk' });
    for (const method of ['session.fileUrl', 'push.native.registration', 'settings.get', 'constructor'])
      expect(connectReplyTravel(method)).toEqual({ lane: 'ordered' });
    expect(connectRequestTravel('session.prompt', { sessionId: 'a', text: 'x' })).toEqual({
      lane: 'ordered',
      after: 'a',
    });
  });
});

describe('compression', () => {
  it('pads to 4 KiB and leaves small or dense frames alone', async () => {
    const l = link();
    l.desktop.send(res(1, 'x'.repeat(20_000)), connectReplyTravel('git.status'));
    l.desktop.send(res(2, 'x'), connectReplyTravel('git.status'));
    l.desktop.send(res(3, noise(30_000)), connectReplyTravel('git.status'));
    await vi.waitFor(() => expect(l.got).toHaveLength(3));
    const [first] = l.packets;
    expect(first?.[4]).toBe(1);
    expect((first?.length ?? 0) - 5).toBe(4096);
    // A dense frame may still win a page from base64, but it is never larger than the plain one.
    expect(l.packets.at(-1)?.length).toBeLessThanOrEqual(res(3, noise(30_000)).length + 7);
  });
});

describe('limits', () => {
  it('carries a message close to 16 MiB in both lanes and refuses a larger one without closing', async () => {
    const l = link();
    const big = res(1, 'é'.repeat(CONNECT_MESSAGE_MAX / 2 - 100));
    expect(l.desktop.send(big)).toBe(true);
    expect(l.desktop.send(big, bulk)).toBe(true);
    expect(l.desktop.send(res(2, 'é'.repeat(CONNECT_MESSAGE_MAX / 2)))).toBe(false);
    await vi.waitFor(() => expect(l.got).toHaveLength(2), 10_000);
    expect(l.got.every((json) => json === big)).toBe(true);
    expect(l.failed).not.toHaveBeenCalled();
  }, 20_000);

  it('refuses more bulk than fits, and ends a peer that stopped reading ordered packets', async () => {
    const l = link(true);
    const file = res(1, 'x'.repeat(10 * 1024 * 1024));
    expect([1, 2, 3, 4].map(() => l.desktop.send(file, bulk))).toEqual([true, true, true, false]);
    expect(l.failed).not.toHaveBeenCalled();
    for (let i = 0; i < 6; i++) l.desktop.send(file);
    expect(l.failed).toHaveBeenCalledOnce();
    l.desktop.stop();
    l.release();
  });

  const good = Buffer.from(`[${res(1, 'ok')}]`);
  const big = zipped(`[${res(1, 'x'.repeat(5000))}]`);
  const dirty = Buffer.from(big);
  dirty[dirty.length - 1] = 1;
  it.each<[string, Buffer[]]>([
    ['an unknown flag', [packet(3, good)]],
    ['an empty packet', [packet(0, Buffer.alloc(0))]],
    ['a length over 16 MiB', [Buffer.from([1, 0, 0, 2, 0])]],
    ['33 frames', [packet(0, Buffer.from(`[${Array(33).fill('{}').join()}]`))]],
    ['a frame that is not an object', [packet(0, Buffer.from('[1]'))]],
    ['invalid UTF-8', [packet(0, Buffer.from([91, 34, 255, 34, 93]))]],
    ['gzip without padding', [packet(1, zipped(`[${res(1, 'x')}]`, 1))]],
    ['gzip with data in the padding', [packet(1, dirty)]],
    ['two frames in gzip', [packet(1, zipped(`[${res(1, 1)},${res(2, 2)}]`))]],
    ['a compressed event', [packet(1, zipped(`[${event(1)}]`))]],
    ['an inflated message over 16 MiB', [packet(1, zipped(`[${res(1, 'x'.repeat(CONNECT_MESSAGE_MAX))}]`))]],
    ['a fragment over 32 KiB', [fragment(1, 0, Buffer.alloc(32 * 1024 + 1))]],
    ['an empty fragment', [fragment(1, 0, Buffer.alloc(0))]],
    ['a fifth open stream', [1, 2, 3, 4, 5].map((id) => fragment(id, 0, Buffer.alloc(1)))],
    ['a reused stream', [2, 1].map((id) => fragment(id, 1, Buffer.concat([Buffer.from([0]), good])))],
    ['a fragment inside fragments', [fragment(1, 1, Buffer.concat([Buffer.from([2]), good]))]],
  ])('refuses %s', async (_name, packets) => {
    const failed = vi.fn();
    const frames = new ConnectFrames(
      true,
      () => {},
      () => {},
      failed,
    );
    for (const p of packets) frames.receive(p);
    await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
  });

  it('bounds what unfinished streams may hold', async () => {
    const failed = vi.fn();
    const frames = new ConnectFrames(
      true,
      () => {},
      () => {},
      failed,
    );
    const chunk = Buffer.alloc(32 * 1024);
    for (let i = 0; i < 3 * 512 && !failed.mock.calls.length; i++)
      frames.receive(fragment(1 + Math.floor(i / 512), 0, chunk));
    expect(failed).toHaveBeenCalledOnce();
  });

  it('refuses compressed input from a phone', () => {
    const failed = vi.fn();
    new ConnectFrames(
      false,
      () => {},
      () => {},
      failed,
    ).receive(packet(1, big));
    expect(failed).toHaveBeenCalledOnce();
  });
});

it('finishes the packet on its way, drops the rest and sends the end last', async () => {
  const l = link(true);
  l.desktop.send(res(1, noise(100_000)));
  await new Promise((resolve) => setTimeout(resolve, 5));
  l.desktop.send(event(1));
  l.desktop.send(res(2, noise(100_000)), bulk);
  const done = l.desktop.finish(['{"type":"close","code":4410}']);
  l.release();
  await done;
  await vi.waitFor(() => expect(l.got).toHaveLength(2));
  expect(l.got[1]).toBe('{"type":"close","code":4410}');
  expect(l.desktop.send(event(2))).toBe(false);
});

it('stops before a waiting batch can escape', async () => {
  const send = vi.fn();
  const frames = new ConnectFrames(true, send, vi.fn(), vi.fn());
  frames.send('{"id":1}');
  frames.stop();
  await new Promise((resolve) => setTimeout(resolve, 15));
  expect(send).not.toHaveBeenCalled();
});
