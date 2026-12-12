/**
 * Hub messages for native Claude (§4.5): never typed, held until the asyncRewake hook's long-poll
 * picks them up. One waiter at a time.
 */
export class HubRewake {
  readonly #queue: { text: string; taken?: () => void; failed?: () => void }[] = [];
  #waiter: ((r: string | null | 'gone') => void) | null = null;
  readonly #pollMs: number;

  constructor(pollMs: number) {
    this.#pollMs = pollMs;
  }

  push(text: string, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const item = {
        text,
        taken: undefined as (() => void) | undefined,
        failed: undefined as (() => void) | undefined,
      };
      const abort = () => {
        const index = this.#queue.indexOf(item);
        if (index >= 0) this.#queue.splice(index, 1);
        reject(signal?.reason);
      };
      if (signal?.aborted) return abort();
      if (signal) {
        signal.addEventListener('abort', abort, { once: true });
        item.taken = () => {
          signal.removeEventListener('abort', abort);
          resolve();
        };
        item.failed = () => {
          signal.removeEventListener('abort', abort);
          reject(new Error('Claude closed before accepting the message'));
        };
      } else resolve();
      this.#queue.push(item);
      if (this.#waiter) this.#waiter(this.#take());
    });
  }

  #take(): string {
    return this.#queue
      .splice(0)
      .map((item) => {
        item.taken?.();
        return item.text;
      })
      .join('\n\n');
  }

  /** The queued messages, or the next one; null when the poll times out, 'gone' when retired. */
  async wait(signal: AbortSignal): Promise<string | null | 'gone'> {
    if (this.#queue.length) return this.#take();
    // SessionStart and every Stop start a new waiter; the older one retires.
    this.#waiter?.('gone');
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(null), this.#pollMs);
      const finish = (r: string | null | 'gone') => {
        clearTimeout(timer);
        if (this.#waiter === finish) this.#waiter = null;
        resolve(r);
      };
      signal.addEventListener('abort', () => finish('gone'));
      this.#waiter = finish;
    });
  }

  close(): void {
    this.#waiter?.('gone');
    this.#waiter = null;
    for (const item of this.#queue.splice(0)) item.failed?.();
  }
}
