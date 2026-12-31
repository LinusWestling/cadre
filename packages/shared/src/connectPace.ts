/** What an honest sender keeps to. The relay ends a pair above 4 MiB/s (8 MiB burst) or 512 messages/s. */
const BYTES_PER_SECOND = 3 * 1024 * 1024;
const BYTE_BURST = 4 * 1024 * 1024;
const MESSAGES_PER_SECOND = 256;

export interface ConnectClock {
  /** Milliseconds that never run backwards. */
  now(): number;
  sleep(ms: number): Promise<void>;
}

const systemClock: ConnectClock = {
  now: () => performance.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * One sending direction of one route. Reuse it when the route redials: the relay may keep counting across sockets.
 * `bytes` are those of a whole binary socket message, encryption included.
 */
export class ConnectPacer {
  private readonly clock: ConnectClock;
  private at: number;
  private bytes = BYTE_BURST;
  private messages = MESSAGES_PER_SECOND;

  constructor(clock: ConnectClock = systemClock) {
    this.clock = clock;
    this.at = clock.now();
  }

  /** Milliseconds until a message of this size may leave. 0 means now. */
  delay(bytes: number): number {
    const now = this.clock.now();
    const seconds = Math.max(0, now - this.at) / 1000;
    this.at = now;
    this.bytes = Math.min(BYTE_BURST, this.bytes + seconds * BYTES_PER_SECOND);
    this.messages = Math.min(MESSAGES_PER_SECOND, this.messages + seconds * MESSAGES_PER_SECOND);
    const short = Math.max(
      (Math.min(bytes, BYTE_BURST) - this.bytes) / BYTES_PER_SECOND,
      (1 - this.messages) / MESSAGES_PER_SECOND,
    );
    return short > 0 ? Math.ceil(short * 1000) : 0;
  }

  /** Resolves when a message of this size may leave. The caller sends it before it asks again. */
  async ready(bytes: number): Promise<void> {
    for (let ms = this.delay(bytes); ms > 0; ms = this.delay(bytes)) await this.clock.sleep(ms);
  }

  /** Count a message that leaves now. */
  charge(bytes: number): void {
    this.bytes -= bytes;
    this.messages--;
  }
}
