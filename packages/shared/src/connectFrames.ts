import { Uint8ArrayList } from 'uint8arraylist';
import { ConnectText } from './connectText.ts';

const MAX = 4 * 1024 * 1024;
const MAX_PENDING = MAX * 2;
const BATCH = 32;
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
      requireValid(value && value.length + out.byteLength <= MAX);
      out.append(value);
    }
    await writing;
    return out.subarray();
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** One ordered queue in each direction per handshake. Only the desktop can mark isolated snapshots. */
export class ConnectFrames {
  private readonly phone: boolean;
  private readonly text = new ConnectText();
  private readonly output: (bytes: Uint8Array) => void | Promise<void>;
  private readonly deliver: (json: string) => void;
  private readonly failed: () => void;
  private readonly buffer = new Uint8ArrayList();
  private sending = Promise.resolve();
  private reading = Promise.resolve();
  private queued = 0;
  private receiving = 0;
  private count = 0;
  private batch: Uint8Array[] = [];
  private size = 0;
  private fragments = 0;
  private stopped = false;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(
    phone: boolean,
    output: (bytes: Uint8Array) => void | Promise<void>,
    deliver: (json: string) => void,
    failed: () => void,
  ) {
    this.phone = phone;
    this.output = output;
    this.deliver = deliver;
    this.failed = failed;
  }

  send(json: string, snapshot = false) {
    if (this.stopped) return;
    if (json.length > MAX || (snapshot && this.phone)) return this.failed();
    const bytes = encoder.encode(this.phone ? json : this.text.convert(json, true));
    if (bytes.length + 2 > MAX || this.queued + bytes.length > MAX_PENDING || ++this.count > 256)
      return this.failed();
    if (snapshot || bytes.length + this.size > 48 * 1024) this.flush();
    this.queued += bytes.length;
    this.size += bytes.length + 1;
    this.batch.push(bytes);
    if (snapshot || this.batch.length === BATCH || this.size >= 48 * 1024) this.flush(snapshot);
    else this.timer ??= setTimeout(() => this.flush(), 8);
  }

  private flush(snapshot = false): void {
    if (!this.batch.length) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    const batch = this.batch;
    const size = this.size;
    this.batch = [];
    this.size = 0;
    this.sending = this.sending
      .then(async () => {
        if (this.stopped) return;
        const raw = new Uint8Array(size + 1);
        let offset = 0;
        for (const part of batch) {
          raw[offset] = offset === 0 ? 91 : 44;
          offset++;
          raw.set(part, offset);
          offset += part.length;
        }
        raw[offset] = 93;
        const zipped =
          snapshot && raw.length >= 4096 && raw.length < MAX - 4096 ? await transform(raw, false) : raw;
        if (this.stopped) return;
        const compressed = zipped.length < raw.length * 0.9;
        const data = compressed ? zipped : raw;
        const packet = new Uint8Array(data.length + 5);
        new DataView(packet.buffer).setUint32(0, data.length + 1);
        packet[4] = Number(compressed);
        packet.set(data, 5);
        await this.output(packet);
        this.queued -= size - batch.length;
        this.count -= batch.length;
      })
      .catch(this.failed);
  }

  receive(input: Uint8Array) {
    if (this.stopped) return;
    if (input.length + this.receiving > MAX_PENDING || ++this.fragments > 256) return this.failed();
    this.receiving += input.length;
    this.buffer.append(input);
    while (this.buffer.byteLength >= 5) {
      const length = this.buffer.getUint32(0);
      const flag = this.buffer.get(4);
      if (length < 3 || length > MAX + 1 || !(flag === 0 || (flag === 1 && this.phone))) return this.failed();
      if (this.buffer.byteLength < length + 4) return;
      const payload = this.buffer.subarray(5, 4 + length);
      this.buffer.consume(4 + length);
      this.fragments = 0;
      if (++this.count > 256) return this.failed();
      this.reading = this.reading
        .then(async () => {
          if (this.stopped) return;
          const data = flag === 1 ? await transform(payload, true) : payload;
          const frames: unknown = JSON.parse(decoder.decode(data));
          requireValid(Array.isArray(frames) && frames.length > 0 && frames.length <= (flag ? 1 : BATCH));
          for (const f of frames) {
            requireValid(f && typeof f === 'object' && !Array.isArray(f));
            if (flag) requireValid(f.type === 'res' && f.ok === true);
            if (!this.stopped)
              this.deliver(this.phone ? this.text.convert(JSON.stringify(f), false) : JSON.stringify(f));
          }
          this.receiving -= length + 4;
          this.count--;
        })
        .catch(this.failed);
    }
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.batch = [];
    this.buffer.consume(this.buffer.byteLength);
  }
}
