import { Uint8ArrayList } from 'uint8arraylist';
import type { ConnectTravel } from './connectContent.ts';
import { ConnectText } from './connectText.ts';

/** One message, before and after decompression. A message is the JSON array inside a packet. */
export const CONNECT_MESSAGE_MAX = 16 * 1024 * 1024;

const PLAIN = 0;
const GZIP = 1;
const FRAGMENT = 2;

const FRAGMENT_BYTES = 32 * 1024;
const PAD = 4096;
const COMPRESS_FROM = 4096;
/** Frames in one uncompressed packet, and the size and time after which a batch leaves. */
const BATCH = 32;
const BATCH_BYTES = 48 * 1024;
const BATCH_MS = 8;
const STREAMS = 4;
/** The open streams of one direction together. The sender does not open one that would not fit. */
const REASSEMBLY_MAX = 2 * CONNECT_MESSAGE_MAX;
/** A peer this far behind is gone. Bulk is refused instead, because its caller can ask again. */
const ORDERED_MAX = 48 * 1024 * 1024;
const BULK_MAX = 2 * CONNECT_MESSAGE_MAX;
const FRAMES_MAX = 4096;
const RECEIVE_MAX = 64 * 1024 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function requireValid(value: unknown): asserts value {
  if (!value) throw new Error('Invalid Connect frame');
}

// Stream both transforms. Never materialize an unbounded inflate result.
async function transform(input: Uint8Array, decompress: boolean): Promise<Uint8Array> {
  const codec = decompress ? new DecompressionStream('gzip') : new CompressionStream('gzip');
  const writer = codec.writable.getWriter();
  const writing = writer.write(new Uint8Array(input)).then(() => writer.close());
  void writing.catch(() => {});
  const reader = codec.readable.getReader();
  const out = new Uint8ArrayList();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      requireValid(value && value.length + out.byteLength <= CONNECT_MESSAGE_MAX);
      out.append(value);
    }
    await writing;
    return out.subarray();
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** The flag and payload of a packet: what a length prefix precedes and what fragments join to. */
function plain(frames: Uint8Array[]): Uint8Array {
  const body = new Uint8Array(2 + frames.reduce((n, f) => n + f.length + 1, 0));
  body[0] = PLAIN;
  let offset = 1;
  for (const frame of frames) {
    body[offset] = offset === 1 ? 91 : 44;
    body.set(frame, offset + 1);
    offset += frame.length + 1;
  }
  body[offset] = 93;
  return body;
}

/** The compressed form of a single frame, padded so its length says less, or the plain one if that is no longer. */
async function packed(frame: Uint8Array): Promise<Uint8Array> {
  const body = plain([frame]);
  const zipped = await transform(body.subarray(1), false);
  const size = Math.ceil((4 + zipped.length) / PAD) * PAD;
  if (size >= body.length - 1) return body;
  const out = new Uint8Array(1 + size);
  out[0] = GZIP;
  new DataView(out.buffer).setUint32(1, zipped.length);
  out.set(zipped, 5);
  return out;
}

function withLength(body: Uint8Array): Uint8Array {
  const packet = new Uint8Array(4 + body.length);
  new DataView(packet.buffer).setUint32(0, body.length);
  packet.set(body, 4);
  return packet;
}

interface Frame {
  bytes: Uint8Array;
  compress: boolean;
  after?: string;
}

interface Outgoing extends Frame {
  id?: number;
  body?: Uint8Array;
  sent: number;
}

/**
 * Packets in both directions of one encrypted channel. The ordered lane is a queue. Bulk frames travel as fragments,
 * and every waiting ordered packet goes before the next fragment.
 */
export class ConnectFrames {
  private readonly phone: boolean;
  private readonly text = new ConnectText();
  private readonly output: (packet: Uint8Array) => void | Promise<void>;
  private readonly deliver: (json: string) => void;
  private readonly fail: () => void;

  private ordered: Frame[] = [];
  private orderedBytes = 0;
  private bulk: Outgoing[] = [];
  private active: Outgoing[] = [];
  private bulkBytes = 0;
  private streamId = 0;
  private pumping?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;

  private readonly buffer = new Uint8ArrayList();
  private readonly streams = new Map<number, Uint8ArrayList>();
  private lastStream = 0;
  private reassembly = 0;
  private reading = Promise.resolve();
  private decoding = 0;
  private decodingBytes = 0;
  private chunks = 0;
  private stopped = false;
  private failed = false;

  /** `output` resolves when the packet left this device. Packets are written one at a time. */
  constructor(
    phone: boolean,
    output: (packet: Uint8Array) => void | Promise<void>,
    deliver: (json: string) => void,
    failed: () => void,
  ) {
    this.phone = phone;
    this.output = output;
    this.deliver = deliver;
    this.fail = () => {
      if (this.failed || this.stopped) return;
      this.failed = true;
      failed();
    };
  }

  /** False: too large, or too much bulk is waiting. Nothing was sent and the channel is still fine. */
  send(json: string, travel: ConnectTravel = { lane: 'ordered' }): boolean {
    if (this.stopped || this.failed || json.length + 2 > CONNECT_MESSAGE_MAX) return false;
    const { after } = travel;
    const waits = (f: Frame) => after !== undefined && f.after === after;
    // Overtaking the frame it depends on would reverse them, so it follows that one through the bulk lane.
    const bulk = travel.lane === 'bulk' || this.bulk.some(waits) || this.active.some(waits);
    // Only an ordered frame may refer to the text before it.
    const bytes = encoder.encode(this.phone || bulk ? json : this.text.convert(json, true));
    if (bytes.length + 2 > CONNECT_MESSAGE_MAX) return false;
    const frame: Frame = {
      bytes,
      compress: !!travel.compress && bytes.length >= COMPRESS_FROM,
      ...(after === undefined ? {} : { after }),
    };
    if (this.ordered.length + this.bulk.length >= FRAMES_MAX) {
      this.fail();
      return false;
    }
    if (bulk) {
      if (this.bulkBytes + bytes.length > BULK_MAX) return false;
      this.bulkBytes += bytes.length;
      this.bulk.push({ ...frame, sent: 0 });
      this.admit();
      return true;
    }
    if (this.orderedBytes + bytes.length > ORDERED_MAX) {
      this.fail();
      return false;
    }
    this.orderedBytes += bytes.length;
    this.ordered.push(frame);
    if (frame.compress || this.ordered.length >= BATCH || this.orderedBytes >= BATCH_BYTES) this.pump();
    else if (!this.pumping) this.timer ??= setTimeout(() => this.pump(), BATCH_MS);
    return true;
  }

  /** Drop what waits, let the packet that is on its way finish, then send these frames as the last ones. */
  async finish(frames: string[]): Promise<void> {
    this.stop();
    await this.pumping;
    if (!this.failed) await this.output(withLength(plain(frames.map((f) => encoder.encode(f)))));
  }

  private pump(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.pumping || this.stopped) return;
    this.pumping = Promise.resolve()
      .then(() => this.drain())
      .catch(() => this.fail())
      .finally(() => {
        this.pumping = undefined;
        // Something can arrive between the last look and this turn.
        if (this.ordered.length || this.active.some((s) => s.body)) this.pump();
      });
  }

  private async drain(): Promise<void> {
    while (!this.stopped && !this.failed) {
      const packet = this.ordered.length ? await this.orderedPacket() : this.fragment();
      if (!packet || this.stopped) return;
      await this.output(packet);
    }
  }

  private async orderedPacket(): Promise<Uint8Array | undefined> {
    let size = 0;
    let count = 0;
    for (const f of this.ordered) {
      if (count && (f.compress || count === BATCH || size + f.bytes.length > BATCH_BYTES)) break;
      size += f.bytes.length;
      count++;
      if (f.compress) break;
    }
    const batch = this.ordered.splice(0, count);
    this.orderedBytes -= size;
    const [first] = batch;
    if (!first) return;
    return withLength(first.compress ? await packed(first.bytes) : plain(batch.map((f) => f.bytes)));
  }

  /** Open streams in order, as long as the other side has room for them. */
  private admit(): void {
    const held: string[] = [];
    for (const s of this.active) if (s.after !== undefined) held.push(s.after);
    let room = REASSEMBLY_MAX - this.active.reduce((n, s) => n + s.bytes.length + 3, 0);
    const waiting: Outgoing[] = [];
    let full = false;
    for (const s of this.bulk) {
      const blocked = s.after !== undefined && held.includes(s.after);
      full ||= this.active.length >= STREAMS || (!blocked && s.bytes.length + 3 > room);
      if (blocked || full) {
        waiting.push(s);
        if (s.after !== undefined) held.push(s.after);
        continue;
      }
      room -= s.bytes.length + 3;
      if (s.after !== undefined) held.push(s.after);
      this.active.push(s);
      // Compressing takes a while. Ordered packets do not wait for it.
      void Promise.resolve(s.compress ? packed(s.bytes) : plain([s.bytes])).then(
        (body) => {
          s.body = body;
          this.pump();
        },
        () => this.fail(),
      );
    }
    this.bulk = waiting;
  }

  private fragment(): Uint8Array | undefined {
    const index = this.active.findIndex((s) => s.body);
    const [s] = index < 0 ? [] : this.active.splice(index, 1);
    if (!s?.body) return;
    s.id ??= ++this.streamId;
    const chunk = s.body.subarray(s.sent, s.sent + FRAGMENT_BYTES);
    s.sent += chunk.length;
    const last = s.sent === s.body.length;
    const body = new Uint8Array(6 + chunk.length);
    body[0] = FRAGMENT;
    new DataView(body.buffer).setUint32(1, s.id);
    body[5] = Number(last);
    body.set(chunk, 6);
    if (last) {
      this.bulkBytes -= s.bytes.length;
      this.admit();
    } else this.active.push(s); // take turns
    return withLength(body);
  }

  receive(input: Uint8Array) {
    if (this.stopped || this.failed) return;
    this.chunks++;
    this.buffer.append(input);
    if (this.buffer.byteLength + this.reassembly + this.decodingBytes > RECEIVE_MAX || this.chunks > 1024)
      return this.fail();
    try {
      while (this.buffer.byteLength >= 5) {
        const length = this.buffer.getUint32(0);
        const flag = this.buffer.get(4);
        requireValid(length >= 3 && length <= CONNECT_MESSAGE_MAX + 1 && flag <= FRAGMENT);
        requireValid(flag !== FRAGMENT || length <= FRAGMENT_BYTES + 6);
        // Nothing a phone sends is compressed.
        requireValid(flag !== GZIP || this.phone);
        if (this.buffer.byteLength < length + 4) return;
        const body = this.buffer.subarray(4, 4 + length);
        this.buffer.consume(4 + length);
        this.chunks = 0;
        if (flag === FRAGMENT) this.join(body);
        else this.decode(body);
      }
    } catch {
      this.fail();
    }
  }

  private join(body: Uint8Array): void {
    requireValid(body.length > 6 && (body[5] === 0 || body[5] === 1));
    const id = new DataView(body.buffer, body.byteOffset).getUint32(1);
    let stream = this.streams.get(id);
    if (!stream) {
      requireValid(id > this.lastStream && this.streams.size < STREAMS);
      this.lastStream = id;
      stream = new Uint8ArrayList();
      this.streams.set(id, stream);
    }
    const chunk = body.subarray(6);
    stream.append(chunk);
    this.reassembly += chunk.length;
    requireValid(stream.byteLength <= CONNECT_MESSAGE_MAX + 1 && this.reassembly <= REASSEMBLY_MAX);
    if (!body[5]) return;
    this.streams.delete(id);
    this.reassembly -= stream.byteLength;
    const joined = stream.subarray();
    requireValid(joined.length >= 3 && (joined[0] === PLAIN || (joined[0] === GZIP && this.phone)));
    this.decode(joined);
  }

  /** Both lanes decode one after the other, so inflating a transcript cannot let a newer event pass it. */
  private decode(body: Uint8Array): void {
    requireValid(++this.decoding <= FRAMES_MAX);
    this.decodingBytes += body.length;
    this.reading = this.reading
      .then(async () => {
        if (this.stopped || this.failed) return;
        const zipped = body[0] === GZIP;
        const text = decoder.decode(zipped ? await unpacked(body) : body.subarray(1));
        const frames: unknown = JSON.parse(text);
        requireValid(Array.isArray(frames) && frames.length > 0 && frames.length <= (zipped ? 1 : BATCH));
        for (const f of frames) {
          requireValid(f && typeof f === 'object' && !Array.isArray(f));
          if (zipped) requireValid(f.type === 'res' && f.ok === true);
          if (this.stopped) return;
          const json = JSON.stringify(f);
          this.deliver(this.phone ? this.text.convert(json, false) : json);
        }
        this.decodingBytes -= body.length;
        this.decoding--;
      })
      .catch(() => this.fail());
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.ordered = [];
    this.bulk = [];
    this.active = [];
    this.streams.clear();
    this.buffer.consume(this.buffer.byteLength);
  }
}

async function unpacked(body: Uint8Array): Promise<Uint8Array> {
  const payload = body.subarray(1);
  requireValid(payload.length >= PAD && payload.length % PAD === 0);
  const length = new DataView(payload.buffer, payload.byteOffset).getUint32(0);
  const padding = payload.length - 4 - length;
  requireValid(length > 0 && padding >= 0 && padding < PAD);
  requireValid(payload.subarray(4 + length).every((byte) => byte === 0));
  return transform(payload.subarray(4, 4 + length), true);
}
