import type { EventMap, EventTopic, MethodName, MethodParams, MethodResult } from '@aieditor/shared';
import type { ConnState } from '../../src/api/client.ts';
import type { LiveApi } from '../../src/api/live.ts';

type Answer = (params: unknown) => unknown;

/**
 * An ApiClient stand-in for store tests: answers calls from `answers` (a function may throw or return a
 * promise), records them, and lets the test emit events and change the connection state.
 */
export class FakeApi implements LiveApi {
  state: ConnState = 'connecting';
  readonly calls: Array<{ method: string; params: unknown }> = [];
  readonly answers = new Map<string, Answer>();
  /** Sessions whose transcript is followed now, one entry per reader. */
  readonly followed: string[] = [];
  #listeners = new Map<string, Set<(d: unknown) => void>>();
  #stateListeners = new Set<() => void>();

  answer<M extends MethodName>(
    method: M,
    fn: (params: MethodParams<M>) => MethodResult<M> | Promise<MethodResult<M>>,
  ) {
    this.answers.set(method, fn as Answer);
    return this;
  }

  call<M extends MethodName>(method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
    this.calls.push({ method, params });
    if (this.state !== 'open') return Promise.reject(new Error('not connected'));
    const fn = this.answers.get(method);
    if (!fn) return Promise.reject(new Error(`no answer for ${method}`));
    try {
      return Promise.resolve(fn(params) as MethodResult<M>);
    } catch (e) {
      return Promise.reject(e);
    }
  }

  on<T extends EventTopic>(topic: T, cb: (data: EventMap[T]) => void): () => void {
    let set = this.#listeners.get(topic);
    if (!set) {
      set = new Set();
      this.#listeners.set(topic, set);
    }
    const l = cb as (d: unknown) => void;
    set.add(l);
    return () => {
      set.delete(l);
    };
  }

  onState(cb: () => void): () => void {
    this.#stateListeners.add(cb);
    return () => this.#stateListeners.delete(cb);
  }

  follow(sessionId: string): () => void {
    this.followed.push(sessionId);
    return () => {
      this.followed.splice(this.followed.indexOf(sessionId), 1);
    };
  }

  emit<T extends EventTopic>(topic: T, data: EventMap[T]): void {
    for (const cb of this.#listeners.get(topic) ?? []) cb(data);
  }

  setState(s: ConnState): void {
    this.state = s;
    for (const cb of this.#stateListeners) cb();
  }

  /** Listeners currently attached for a topic. */
  listeners(topic: EventTopic): number {
    return this.#listeners.get(topic)?.size ?? 0;
  }

  callsOf(method: MethodName): number {
    return this.calls.filter((c) => c.method === method).length;
  }
}

/** Let pending promise callbacks run. */
export const flush = () => new Promise((r) => setTimeout(r, 0));
