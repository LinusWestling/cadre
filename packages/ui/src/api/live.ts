import type { EventMap, EventTopic, MethodName, MethodParams, MethodResult } from '@aieditor/shared';
import { useSyncExternalStore } from 'react';
import { type ApiClient, ApiError } from './client.ts';
import { useApiContext } from './context.ts';

/**
 * "Fetch a snapshot over RPC, then follow events", written once. A store is shared by every component that
 * reads it (one per ApiClient, and per key for keyed data such as a transcript), loads when the first reader
 * subscribes and again on every reconnect. Copy of the `domains/usage/data.ts` pattern.
 * A keyed store can also be kept while nobody reads it (`keep`): it then shows what it had at once and loads only
 * what changed since.
 */

export interface LiveSnapshot<S> {
  data: S;
  /** The first answer (or error) arrived. */
  loaded: boolean;
  /** A load is in flight. Not set while kept data is caught up: there is nothing to wait for. */
  loading: boolean;
  error: Error | undefined;
}

/** Data as of `cursor`: with it the daemon can tell what changed since. */
export interface Kept<S> {
  data: S;
  cursor: string;
}

/** How a store's data changes on daemon events: return the same reference for "no change". */
export type LiveHandlers<S> = { [T in EventTopic]?: (state: S, data: EventMap[T]) => S };

export interface LiveSource<S> {
  initial: S;
  load: () => Promise<S>;
  on: LiveHandlers<S>;
  /** Receives the accepted snapshot after events that overtook it are applied. */
  onLoad?: (data: S) => void;
  /** `on` for an event applied again on an answer it overtook, where that differs. */
  replay?: LiveHandlers<S>;
  /** Makes the store keepable: everything without `kept`, else `kept` with what changed since folded in. */
  loadSince?: (kept: Kept<S> | undefined) => Promise<Kept<S>>;
  /** The session whose `session.item` events this store needs while it is read (ApiClient.follow). */
  session?: string;
}

/** The narrow part of ApiClient a store uses (tests pass a fake). */
export type LiveApi = Pick<ApiClient, 'state' | 'call' | 'on' | 'onState' | 'follow'>;

interface StoreLife {
  /** The first reader came. */
  active(): void;
  /** The last reader left; `kept`: the store still holds data worth keeping. */
  idle(kept: boolean): void;
}

export class LiveStore<S> {
  #snap: LiveSnapshot<S>;
  #subs = new Set<() => void>();
  #offs: Array<() => void> | null = null;
  #gen = 0;
  /**
   * The data to load changes onto, for a source with `loadSince`. Events that arrive while a load is in flight are
   * shown, but never enter this: they can be newer than something we missed and do not have yet, so the order would
   * be wrong. The answer has the right order; what arrived meanwhile is then applied to it again (`#during`).
   */
  #base: Kept<S> | undefined;
  /** Nothing was missed since the last answer, so the data shown can become the base. */
  #synced = false;
  #inFlight = false;
  /**
   * Events since the load in flight was asked for. One sent just after the daemon read its
   * answer overtakes that answer, which is then older. Applying all of them again is right: those older than the
   * answer also came before it, so the last one for an item is never older than the answer.
   */
  #during: Array<(state: S) => S> = [];
  #waiting: Array<() => void> = [];

  readonly #api: LiveApi;
  readonly #source: LiveSource<S>;
  readonly #life: StoreLife | undefined;

  constructor(api: LiveApi, source: LiveSource<S>, life?: StoreLife) {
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
  reload = (): Promise<S> => {
    const { load, loadSince } = this.#source;
    if (!loadSince) return this.refresh(load);
    this.#rebase();
    const base = this.#base;
    return this.#run(() => loadSince(base));
  };

  /** A mutation succeeded. If its event was missed, read current state instead of applying a possibly stale reply. */
  async refreshAfterWrite(shown: (data: NonNullable<S>) => boolean): Promise<void> {
    const { data } = this.#snap;
    // Unkeyed stores keep listening when a screen is hidden. A stopped store loads when it reopens.
    if (!this.#offs || (data != null && shown(data))) return;
    // A read failure is already visible on the store. Retrying the write could duplicate it.
    await this.reload().catch(() => {});
  }

  /** Load with alternate params while preserving the same subscribers and stale-result handling. */
  refresh(load: () => Promise<S>): Promise<S> {
    return this.#run(() => load().then((data) => ({ data })));
  }

  /** Replace the data with a newer answer (e.g. the result of a mutation); a load in flight is dropped. */
  set = (data: S): void => {
    this.#gen++;
    this.#emit({ data, loaded: true, loading: false, error: undefined });
    this.#settle();
  };

  /**
   * Resolves when the load that is in flight, or that comes with the connection, is done; undefined when there is
   * none to wait for.
   */
  whenCurrent(): Promise<void> | undefined {
    const { state } = this.#api;
    const coming = state === 'connecting' || state === 'paused' || (state === 'open' && this.#inFlight);
    if (!this.#offs || !coming) return undefined;
    return new Promise((resolve) => this.#waiting.push(resolve));
  }

  /** Do not keep the data once the last reader leaves. */
  forget(): void {
    this.#base = undefined;
  }

  #run(load: () => Promise<{ data: S } | Kept<S>>): Promise<S> {
    const gen = ++this.#gen;
    this.#synced = false;
    this.#inFlight = true;
    this.#during = [];
    if (!this.#base) this.#emit({ ...this.#snap, loading: true });
    return load().then(
      (answer) => {
        if (gen !== this.#gen) return answer.data;
        if ('cursor' in answer) this.#base = answer;
        const data = this.#during.reduce((state, apply) => apply(state), answer.data);
        this.#synced = true;
        this.#source.onLoad?.(data);
        this.#emit({ data, loaded: true, loading: false, error: undefined });
        if (gen === this.#gen) this.#settle();
        return data;
      },
      (error: Error) => {
        if (gen === this.#gen) {
          // Removed while we were not listening: show what is there, keep none of it.
          if (error instanceof ApiError && error.code === 'not_found') this.forget();
          // A connection that went away is no answer: the next one loads again.
          if (this.#api.state !== 'open') this.#emit({ ...this.#snap, loading: false });
          else {
            this.#emit({ ...this.#snap, loaded: true, loading: false, error });
            this.#settle();
          }
        }
        throw error;
      },
    );
  }

  #emit(next: LiveSnapshot<S>): void {
    const s = this.#snap;
    if (
      next.data === s.data &&
      next.loaded === s.loaded &&
      next.loading === s.loading &&
      next.error === s.error
    )
      return;
    this.#snap = next;
    for (const cb of this.#subs) cb();
  }

  #settle(): void {
    this.#inFlight = false;
    this.#during = [];
    for (const resolve of this.#waiting.splice(0)) resolve();
  }

  #rebase(): void {
    if (this.#base && this.#synced) this.#base = { ...this.#base, data: this.#snap.data };
    this.#synced = false;
  }

  #start(): void {
    this.#life?.active();
    const load = () => void this.reload().catch(() => {});
    const onState = () => {
      const { state } = this.#api;
      if (state === 'open') load();
      else if (state === 'offline' || state === 'unauthorized') {
        this.#gen++;
        this.#emit({ ...this.#snap, loading: false });
        this.#settle();
      }
    };
    const offs = [this.#api.onState(onState)];
    if (this.#source.session !== undefined) offs.push(this.#api.follow(this.#source.session));
    for (const topic of Object.keys(this.#source.on) as EventTopic[]) {
      const apply = this.#source.on[topic] as (s: S, d: unknown) => S;
      const again = (this.#source.replay?.[topic] as typeof apply | undefined) ?? apply;
      offs.push(
        this.#api.on(topic, (d) => {
          if (this.#inFlight) this.#during.push((s) => again(s, d));
          this.#emit({ ...this.#snap, data: apply(this.#snap.data, d) });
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
    this.#rebase();
    const kept = this.#base;
    this.#snap = {
      data: kept ? kept.data : this.#source.initial,
      loaded: !!kept,
      loading: false,
      error: undefined,
    };
    this.#settle();
    this.#life?.idle(!!kept);
  }
}

/** Per topic: the key whose kept data goes (null: none). */
type DropOn = { [P in EventTopic]?: (data: EventMap[P]) => string | null | undefined };

/** Which stores of a keyed family stay in memory while nobody reads them. Needs a source with `loadSince`. */
export interface KeepUnread {
  /** The most unread stores to keep: the one left longest ago goes first. */
  max: number;
  dropOn?: DropOn;
}

/**
 * One store per ApiClient and key. With `keyed`, a store leaves the family when nobody reads it, unless `keep` says
 * otherwise; without, it lives as long as the ApiClient.
 */
export interface LiveFamily<S> {
  (api: LiveApi, key?: string): LiveStore<S>;
  /** Drop the kept data of every other key: what it belongs to is gone. */
  keepOnly(api: LiveApi, keys: Iterable<string>): void;
}

export function liveFamily<S>(
  source: (api: LiveApi, key: string) => LiveSource<S>,
  keyed: boolean,
  keep?: KeepUnread,
): LiveFamily<S> {
  interface Members {
    stores: Map<string, LiveStore<S>>;
    /** Keys of kept stores without a reader, the one left longest ago first. */
    unread: Set<string>;
  }
  const families = new WeakMap<LiveApi, Members>();

  const drop = (m: Members, key: string) => {
    m.stores.get(key)?.forget();
    if (m.unread.delete(key)) m.stores.delete(key);
  };
  const create = (api: LiveApi): Members => {
    const m: Members = { stores: new Map(), unread: new Set() };
    families.set(api, m);
    if (!keep) return m;
    for (const [topic, keyOf] of Object.entries(keep.dropOn ?? {})) {
      api.on(topic as EventTopic, (d) => {
        const key = (keyOf as (d: unknown) => string | null | undefined)(d);
        if (key) drop(m, key);
      });
    }
    // Unpaired or revoked: nothing of the computer stays behind.
    api.onState(() => {
      if (api.state === 'unauthorized') for (const key of [...m.stores.keys()]) drop(m, key);
    });
    return m;
  };

  const store = (api: LiveApi, key = ''): LiveStore<S> => {
    const m = families.get(api) ?? create(api);
    const found = m.stores.get(key);
    if (found) return found;
    const life: StoreLife = {
      active: () => {
        m.unread.delete(key);
        m.stores.set(key, store);
      },
      idle: (kept) => {
        if (m.stores.get(key) !== store) return;
        if (!keep || !kept) {
          m.stores.delete(key);
          return;
        }
        m.unread.add(key);
        for (const oldest of m.unread) {
          if (m.unread.size <= keep.max) break;
          m.unread.delete(oldest);
          m.stores.delete(oldest);
        }
      },
    };
    const store: LiveStore<S> = new LiveStore(api, source(api, key), keyed ? life : undefined);
    m.stores.set(key, store);
    return store;
  };
  return Object.assign(store, {
    keepOnly: (api: LiveApi, keys: Iterable<string>) => {
      const m = families.get(api);
      if (!m) return;
      const there = new Set(keys);
      for (const key of [...m.stores.keys()]) if (!there.has(key)) drop(m, key);
    },
  });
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
  /** Told of every whole list the daemon answers. */
  onLoad?: (api: LiveApi, list: T[]) => void;
  /** The key is a session: its `session.item` events are asked for while the list is read. */
  ofSession?: boolean;
  /** Keep a key's list in memory while nobody reads it, and after that load only what changed. */
  keep?: KeepUnread & {
    /** Params that ask for what changed after `cursor`. */
    since: (key: string, cursor: string) => MethodParams<M>;
    /** `partial`: the answer holds only what changed, in list order; else it is the whole list. */
    answer: (result: MethodResult<M>) => { cursor: string; partial: boolean };
    /**
     * Per `upsertOn` topic: the event adds an item. One that only changes an item cannot bring it back when it is
     * applied again on an answer that no longer has it.
     */
    adds?: { [P in EventTopic]?: (data: EventMap[P]) => boolean };
  };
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

/**
 * Put changed items into the list by id, new ones at the end. Items that did not really change keep their identity,
 * and so does the list when none did: nothing renders again for them.
 */
export function mergeById<T>(list: T[], items: T[], id: (t: T) => string): T[] {
  if (!items.length) return list;
  const at = new Map(list.map((x, i) => [id(x), i]));
  const next = list.slice();
  let changed = false;
  for (const item of items) {
    const i = at.get(id(item));
    if (i !== undefined && JSON.stringify(next[i]) === JSON.stringify(item)) continue;
    changed = true;
    if (i === undefined) at.set(id(item), next.push(item) - 1);
    else next[i] = item;
  }
  return changed ? next : list;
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
  const replay: Record<string, (s: T[], d: never) => T[]> = {};
  for (const [topic, f] of Object.entries(spec.keep?.adds ?? {})) {
    const adds = f as (d: unknown) => boolean;
    const apply = on[topic] as (s: T[], d: unknown) => T[];
    replay[topic] = (s, d) => {
      const next = apply(s, d);
      return next.length > s.length && !adds(d) ? s : next;
    };
  }
  for (const [topic, r] of Object.entries(spec.removeOn ?? {})) {
    const pick = r as (d: unknown, key: string) => string | null | undefined;
    on[topic] = (s, d) => {
      const id = pick(d, key);
      return id && s.some((x) => spec.id(x) === id) ? s.filter((x) => spec.id(x) !== id) : s;
    };
  }
  const items = (r: MethodResult<M>) => (spec.select ? spec.select(r) : (r as unknown as T[]));
  const { keep } = spec;
  return {
    initial: [],
    load: async () => sorted(items(await api.call(spec.method, params))),
    ...(spec.onLoad ? { onLoad: (list: T[]) => spec.onLoad?.(api, list) } : {}),
    on: on as LiveHandlers<T[]>,
    replay: replay as LiveHandlers<T[]>,
    ...(spec.ofSession ? { session: key } : {}),
    ...(keep
      ? {
          loadSince: async (kept) => {
            const r = await api.call(spec.method, kept ? keep.since(key, kept.cursor) : params);
            const { cursor, partial } = keep.answer(r);
            if (!partial || !kept) return { data: sorted(items(r)), cursor };
            const data = mergeById(kept.data, items(r), spec.id);
            return { data: data === kept.data ? data : sorted(data), cursor };
          },
        }
      : {}),
  };
}

const EMPTY_LIST: LiveSnapshot<never[]> = { data: [], loaded: false, loading: false, error: undefined };
const rejectIdle = () => Promise.reject(new Error('nothing to load'));

/**
 * A live list: one store per ApiClient (per key when `params` is a function). Read it in a component with
 * `useLiveList(family, key?)`; outside React with `family(api, key)`.
 */
export function createLiveStore<M extends MethodName, T>(spec: LiveListSpec<M, T>): LiveFamily<T[]> {
  return liveFamily((api, key) => listSource(spec, api, key), typeof spec.params === 'function', spec.keep);
}

/** Read a live list; `key` picks the store of a keyed family, `null` reads nothing. */
export function useLiveList<T>(family: LiveFamily<T[]>, key: string | null = ''): LiveList<T> {
  const { api } = useApiContext();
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
  const { api } = useApiContext();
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
