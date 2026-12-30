import { EventEmitter } from 'node:events';
import { vi } from 'vitest';

/** In-memory relay endpoint. Hold sends to model a socket that has stopped draining. */
export class RelaySocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  peakBuffered = 0;
  held = false;
  fail = false;
  deliver: (data: Uint8Array) => void = () => {};
  pending: ((error?: Error) => void)[] = [];

  send(data: Uint8Array, _options: unknown, sent: (error?: Error) => void) {
    if (this.fail) throw new Error('send failed');
    this.bufferedAmount += data.length;
    this.peakBuffered = Math.max(this.peakBuffered, this.bufferedAmount);
    const complete = (error?: Error) => {
      if (this.readyState !== 1) return;
      this.bufferedAmount -= data.length;
      if (error) sent(error);
      else {
        this.deliver(data);
        setImmediate(sent);
      }
    };
    if (this.held) this.pending.push(complete);
    else queueMicrotask(complete);
  }

  terminate = vi.fn(() => {
    this.readyState = 3;
    this.pending.length = 0;
    this.emit('close');
  });

  drain() {
    this.held = false;
    for (const complete of this.pending.splice(0)) complete();
  }
}
