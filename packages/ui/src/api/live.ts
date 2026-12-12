import type { EventMap, EventTopic, MethodName, MethodParams, MethodResult } from '@aieditor/shared';
import { useSyncExternalStore } from 'react';
import { useApp } from '../state/app.tsx';
import type { ApiClient } from './client.ts';

/**
 * "Fetch a snapshot over RPC, then follow events", written once. A store is shared by every component that
 * reads it (one per ApiClient, and per key for keyed data such as a transcript), loads when the first reader
 * subscribes and again on every reconnect. Copy of the `domains/usage/data.ts` pattern.
 */

export interface LiveSnapshot<S> {
  data: S;
  /** The first answer (or error) arrived. */
  loaded: boolean;
  /** A load is in flight. */
  loading: boolean;
  error: Error | undefined;
}

/** How a store's data changes on daemon events: return the same reference for "no change". */
export type LiveHandlers<S> = { [T in EventTopic]?: (state: S, data: EventMap[T]) => S };

export interface LiveSource<S> {
  initial: S;
  load: () => Promise<S>;
  on: LiveHandlers<S>;
}

/** The narrow part of ApiClient a store uses (tests pass a fake). */
export type LiveApi = Pick<ApiClient, 'state' | 'call' | 'on' | 'onState'>;

export class LiveStore<S> {
  #snap: LiveSnapshot<S>;
  #subs = new Set<() => void>();
  #offs: Array<() => void> | null = null;
  #gen = 0;

  readonly #api: LiveApi;
  readonly #source: LiveSource<S>;
  /** Called on the first subscribe and when the last one leaves (keyed stores drop out of their family). */
  readonly #life: { active(): void; idle(): void } | undefined;

  constructor(api: LiveApi, source: LiveSource<S>, life?: { active(): void; idle(): void }) {
    this.#api = api;
    this.#source = source;
    this.#life = life;
    this.#snap = { data: source.initial, loaded: false, loading: false, error: undefined };
  }

  subscribe = (cb: () => void): (() => void) => {
    this.#subs.add(cb);
    if (!this.#offs) this.#start();
    return () => {
      this.#subs.delete(cb);
      if (this.#subs.size === 0 && this.#life) this.#stop();
    };
  };

  getSnapshot = (): LiveSnapshot<S> => this.#snap;

  /** Fetch the snapshot again. Rejects with the daemon's error (the store keeps its last data). */
  reload = (): Promise<S> => this.refresh(this.#source.load);

  /** Load with alternate params while preserving the same subscribers and stale-result handling. */
  refresh(load: () => Promise<S>): Promise<S> {
    const gen = ++this.#gen;
    this.#emit({ ...this.#snap, loading: true });
    return load().then(
      (data) => {
        if (gen === this.#gen) this.#emit({ data, loaded: true, loading: false, error: undefined });
        return data;
      },
      (error: Error) => {
        if (gen === this.#gen) this.#emit({ ...this.#snap, loaded: true, loading: false, error });
        throw error;
      },
    );
  }

  /** Replace the data with a newer answer (e.g. the result of a mutation); a load in flight is dropped. */
  set = (data: S): void => {
    this.#gen++;
    this.#emit({ data, loaded: true, loading: false, error: undefined });
  };

  #emit(next: LiveSnapshot<S>): void {
    this.#snap = next;
    for (const cb of this.#subs) cb();
  }

  #start(): void {
    this.#life?.active();
    const load = () => void this.reload().catch(() => {});
    const offs = [this.#api.onState(() => this.#api.state === 'open' && load())];
    for (const topic of Object.keys(this.#source.on) as EventTopic[]) {
      const apply = this.#source.on[topic] as (s: S, d: unknown) => S;
      offs.push(
        this.#api.on(topic, (d) => {
          const data = apply(this.#snap.data, d);
          if (data !== this.#snap.data) this.#emit({ ...this.#snap, data });
        }),
      );
    }
    this.#offs = offs;
    if (this.#api.state === 'open') load();
  }

  #stop(): void {
    for (const off of this.#offs ?? []) off();
    this.#offs = null;
    this.#gen++;
    this.#snap = { data: this.#source.initial, loaded: false, loading: false, error: undefined };
    this.#life?.idle();
  }
}

/**
 * One store per ApiClient and key. With `keyed`, a store leaves the family when nobody reads it (a closed
 * chat's transcript is not kept); otherwise it lives as long as the ApiClient.
 */
export type LiveFamily<S> = (api: LiveApi, key?: string) => LiveStore<S>;

export function liveFamily<S>(
  source: (api: LiveApi, key: string) => LiveSource<S>,
  keyed: boolean,
): LiveFamily<S> {
  const families = new WeakMap<LiveApi, Map<string, LiveStore<S>>>();
  return (api, key = '') => {
    let map = families.get(api);
    if (!map) {
      map = new Map();
      families.set(api, map);
    }
    const found = map.get(key);
    if (found) return found;
    const m = map;
    const store: LiveStore<S> = new LiveStore(
      api,
      source(api, key),
      keyed
        ? { active: () => m.set(key, store), idle: () => m.get(key) === store && m.delete(key) }
        : undefined,
    );
    map.set(key, store);
    return store;
  };
}

const IDLE_SUBSCRIBE = () => () => {};

/** Read a store in a component; `null` reads nothing (returns `idle`). */
export function useLiveStore<S>(store: LiveStore<S> | null, idle: LiveSnapshot<S>): LiveSnapshot<S> {
  return useSyncExternalStore(store?.subscribe ?? IDLE_SUBSCRIBE, store?.getSnapshot ?? (() => idle));
}

/* ---------------- lists ---------------- */

/** Per topic: `true` when the payload is the item itself, else how to get the item out (null: not ours). */
type UpsertOn<T> = {
  [P in EventTopic]?:
    | (EventMap[P] extends T ? true : never)
    | ((data: EventMap[P], key: string) => T | null | undefined);
};
/** Per topic: the id of the item to drop (null: not ours). */
type RemoveOn = { [P in EventTopic]?: (data: EventMap[P], key: string) => string | null | undefined };

export interface LiveListSpec<M extends MethodName, T> {
  method: M;
  /** Fixed params, or params per key (makes the store keyed: one per key, dropped when unread). */
  params: MethodParams<M> | ((key: string) => MethodParams<M>);
  /** The list inside the answer; default: the answer is the list. */
  select?: (result: MethodResult<M>) => T[];
  id: (item: T) => string;
  /** Events that add an item or replace the one with the same id (in place). */
  upsertOn: UpsertOn<T>;
  removeOn?: RemoveOn;
  /** Kept sorted by this after every load and upsert. */
  sort?: (a: T, b: T) => number;
}

export interface LiveList<T> {
  list: T[];
  loaded: boolean;
  loading: boolean;
  error: Error | undefined;
  reload: () => Promise<T[]>;
}

/** Replace the item with the same id in place, or append it. */
export function upsertById<T>(list: T[], item: T, id: (t: T) => string): T[] {
  const k = id(item);
  const i = list.findIndex((x) => id(x) === k);
  if (i < 0) return [...list, item];
  const next = list.slice();
  next[i] = item;
  return next;
}

/** A live list's source for one key (exported for tests and non-React readers). */
export function listSource<M extends MethodName, T>(
  spec: LiveListSpec<M, T>,
  api: LiveApi,
  key: string,
): LiveSource<T[]> {
  const params = typeof spec.params === 'function' ? spec.params(key) : spec.params;
  const sorted = (l: T[]) => (spec.sort ? l.slice().sort(spec.sort) : l);
  const on: Record<string, (s: T[], d: never) => T[]> = {};
  for (const [topic, u] of Object.entries(spec.upsertOn)) {
    const pick = (u === true ? (d: unknown) => d as T : u) as (
      d: unknown,
      key: string,
    ) => T | null | undefined;
    on[topic] = (s, d) => {
      const item = pick(d, key);
      return item ? sorted(upsertById(s, item, spec.id)) : s;
    };
  }
  for (const [topic, r] of Object.entries(spec.removeOn ?? {})) {
    const pick = r as (d: unknown, key: string) => string | null | undefined;
    on[topic] = (s, d) => {
      const id = pick(d, key);
      return id && s.some((x) => spec.id(x) === id) ? s.filter((x) => spec.id(x) !== id) : s;
    };
  }
  return {
    initial: [],
    load: () =>
      api.call(spec.method, params).then((r) => sorted(spec.select ? spec.select(r) : (r as unknown as T[]))),
    on: on as LiveHandlers<T[]>,
  };
}

const EMPTY_LIST: LiveSnapshot<never[]> = { data: [], loaded: false, loading: false, error: undefined };
const rejectIdle = () => Promise.reject(new Error('nothing to load'));

/**
 * A live list: one store per ApiClient (per key when `params` is a function). Read it in a component with
 * `useLiveList(family, key?)`; outside React with `family(api, key)`.
 */
export function createLiveStore<M extends MethodName, T>(spec: LiveListSpec<M, T>): LiveFamily<T[]> {
  return liveFamily((api, key) => listSource(spec, api, key), typeof spec.params === 'function');
}

/** Read a live list; `key` picks the store of a keyed family, `null` reads nothing. */
export function useLiveList<T>(family: LiveFamily<T[]>, key: string | null = ''): LiveList<T> {
  const { api } = useApp();
  const store = key === null ? null : family(api, key);
  const snap = useLiveStore<T[]>(store, EMPTY_LIST);
  return {
    list: snap.data,
    loaded: snap.loaded,
    loading: snap.loading,
    error: snap.error,
    reload: store?.reload ?? rejectIdle,
  };
}

/* ---------------- single values ---------------- */

export interface LiveValueSpec<M extends MethodName> {
  method: M;
  params: MethodParams<M>;
  /** Events that carry a newer value. */
  on?: { [T in EventTopic]?: (data: EventMap[T], current: MethodResult<M> | undefined) => MethodResult<M> };
}

export interface LiveValue<V> {
  value: V | undefined;
  loaded: boolean;
  loading: boolean;
  error: Error | undefined;
  reload: () => Promise<V>;
  set: (v: V) => void;
}

/** A live single value (settings, the agent list): one store per ApiClient. Read it with `useLiveValue`. */
export function createLiveValue<M extends MethodName>(
  spec: LiveValueSpec<M>,
): LiveFamily<MethodResult<M> | undefined> {
  type V = MethodResult<M>;
  // Spec handlers read (data, current); LiveStore calls (state, data).
  const on = Object.fromEntries(
    Object.entries(spec.on ?? {}).map(([topic, f]) => [
      topic,
      (s: V | undefined, d: unknown) => (f as (d: unknown, s: V | undefined) => V)(d, s),
    ]),
  ) as LiveHandlers<V | undefined>;
  return liveFamily<V | undefined>(
    (api) => ({ initial: undefined, load: () => api.call(spec.method, spec.params), on }),
    false,
  );
}

export function useLiveValue<V>(family: LiveFamily<V | undefined>): LiveValue<V> {
  const { api } = useApp();
  const store = family(api);
  const snap = useLiveStore(store, store.getSnapshot());
  return {
    value: snap.data,
    loaded: snap.loaded,
    loading: snap.loading,
    error: snap.error,
    reload: store.reload as () => Promise<V>,
    set: store.set,
  };
}
