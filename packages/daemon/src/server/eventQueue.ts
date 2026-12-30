import type { EventMap, EventTopic } from '@aieditor/shared';

/** How often a device gets the events that were held back for it. */
export const FLUSH_MS = 250;

/** One bus event on its way to the clients. Its JSON is made once, and only when some client is sent it. */
export type OutEvent = {
  [T in EventTopic]: { topic: T; data: EventMap[T]; seq: number; json?: string };
}[EventTopic];

export function eventJson(e: OutEvent): string {
  e.json ??= JSON.stringify({ type: 'event', topic: e.topic, data: e.data, seq: e.seq });
  return e.json;
}

/** What a newer event replaces when it has the same key; null for an event that is never held back. */
function holdKey(e: OutEvent): string | null {
  switch (e.topic) {
    case 'session.item':
      return JSON.stringify([e.topic, e.data.sessionId, e.data.item.id]);
    case 'session.tasksChanged':
      // Each event replaces the entire repository task list, including its archive.
      return e.topic;
    case 'session.updated':
      return JSON.stringify([e.topic, e.data.id]);
    case 'toolcall.updated':
      return JSON.stringify([e.topic, e.data.sessionId, e.data.id]);
    default:
      return null;
  }
}

/**
 * The events of one phone. A streaming agent sends its whole message so far with every chunk, so only the latest
 * of each is sent, at most every `FLUSH_MS`; the first one after a quiet period goes out at once. Call `flush`
 * before sending the client anything else: what is held is older than that.
 */
export class EventQueue {
  readonly #send: (e: OutEvent) => void;
  /** Latest event per key, in the order the keys first arrived. Empty while no timer runs. */
  readonly #held = new Map<string, OutEvent>();
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;

  readonly #maxHeld: number;
  constructor(send: (e: OutEvent) => void, maxHeld = Infinity) {
    this.#maxHeld = maxHeld;
    this.#send = send;
  }

  push(e: OutEvent): void {
    if (this.#stopped) return;
    const key = holdKey(e);
    if (key === null) {
      this.flush();
      this.#send(e);
    } else if (this.#timer) {
      this.#held.set(key, merge(this.#held.get(key), e));
      if (this.#held.size >= this.#maxHeld) this.flush();
    } else {
      this.#send(e);
      this.#arm();
    }
  }

  /** Send what is held now, in order. */
  flush(): void {
    const events = [...this.#held.values()];
    this.#held.clear();
    for (const e of events) this.#send(e);
  }

  /** The client is gone: drop what is held and take no more. */
  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#held.clear();
  }

  #arm(): void {
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (!this.#held.size) return;
      this.#arm();
      this.flush();
    }, FLUSH_MS);
    this.#timer.unref();
  }
}

/** The newer event, still an `append` when the client has not seen the item yet. */
function merge(held: OutEvent | undefined, e: OutEvent): OutEvent {
  if (held?.topic !== 'session.item' || e.topic !== 'session.item') return e;
  if (held.data.op !== 'append' || e.data.op === 'append') return e;
  return { topic: e.topic, seq: e.seq, data: { ...e.data, op: 'append' } };
}
