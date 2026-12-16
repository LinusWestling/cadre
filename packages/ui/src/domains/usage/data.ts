import type { ProviderUsage, SessionSummary, Settings } from '@aieditor/shared';
import { useSyncExternalStore } from 'react';
import type { ApiClient } from '../../api/client.ts';
import { useApp } from '../../state/app.tsx';
import { useSessions } from '../sessions/data.ts';
import { useSettings } from '../settings/data.ts';
import type { Sample } from './format.ts';
import { withLastReading } from './logic.ts';

/**
 * One shared view of usage + the few things the strip needs next to it (settings threshold, sessions),
 * per ApiClient. Sessions and settings come from their domain stores; this store owns usage only. Samples of each window's percentage are kept in memory only, to estimate pace from
 * real reports (never a guess): see `minutesLeftAtPace`.
 */
export interface UsageSnapshot {
  usage: ProviderUsage[];
  sessions: SessionSummary[];
  settings: Settings | null;
  /** key: `${provider}:${windowId}` */
  samples: Record<string, Sample[]>;
  /** The daemon answered `usage.snapshot` (false while loading or when the module is missing). */
  loaded: boolean;
}

type UsageOnly = Omit<UsageSnapshot, 'sessions' | 'settings'>;
const EMPTY: UsageOnly = { usage: [], samples: {}, loaded: false };
const MAX_SAMPLES = 20;

class UsageStore {
  #snap: UsageOnly = EMPTY;
  #subs = new Set<() => void>();
  #offs: Array<() => void> = [];
  #started = false;

  api: ApiClient;
  constructor(api: ApiClient) {
    this.api = api;
  }

  subscribe = (cb: () => void): (() => void) => {
    this.#subs.add(cb);
    if (!this.#started) this.#start();
    return () => {
      this.#subs.delete(cb);
    };
  };

  getSnapshot = (): UsageOnly => this.#snap;

  refresh = async (provider?: ProviderUsage['provider']): Promise<void> => {
    const usage = (await this.api.call('usage.refresh', provider ? { provider } : {})).map(withLastReading);
    this.#set({ usage }, usage);
  };

  #set(patch: Partial<UsageOnly>, fromUsage?: ProviderUsage[]) {
    const samples = fromUsage ? this.#withSamples(fromUsage) : this.#snap.samples;
    this.#snap = { ...this.#snap, ...patch, samples };
    for (const cb of this.#subs) cb();
  }

  #withSamples(list: ProviderUsage[]): Record<string, Sample[]> {
    const out = { ...this.#snap.samples };
    for (const u of list) {
      for (const w of u.windows) {
        if (w.usedPct === null || w.stale) continue;
        const key = `${u.provider}:${w.id}`;
        const prev = out[key] ?? [];
        const last = prev[prev.length - 1];
        // A window that reset starts a new series.
        const base = last && w.usedPct < last.pct ? [] : prev;
        if (last && last.pct === w.usedPct && base === prev) {
          out[key] = prev;
          continue;
        }
        out[key] = [...base, { at: Date.now(), pct: w.usedPct }].slice(-MAX_SAMPLES);
      }
    }
    return out;
  }

  #start() {
    this.#started = true;
    const load = () => {
      this.api.call('usage.snapshot', {}).then(
        (list) => {
          const usage = list.map(withLastReading);
          this.#set({ usage, loaded: true }, usage);
        },
        () => this.#set({ loaded: true }),
      );
    };
    if (this.api.state === 'open') load();
    this.#offs.push(
      this.api.onState(() => this.api.state === 'open' && load()),
      this.api.on('usage.updated', (update) => {
        const u = withLastReading(update);
        const usage = [...this.#snap.usage.filter((x) => x.provider !== u.provider), u];
        this.#set({ usage }, [u]);
      }),
    );
  }
}

const stores = new WeakMap<ApiClient, UsageStore>();
function storeFor(api: ApiClient): UsageStore {
  let s = stores.get(api);
  if (!s) {
    s = new UsageStore(api);
    stores.set(api, s);
  }
  return s;
}

export function useUsage(): UsageSnapshot & { refresh: (p?: ProviderUsage['provider']) => Promise<void> } {
  const { api } = useApp();
  const store = storeFor(api);
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { list: sessions } = useSessions();
  const { settings } = useSettings();
  return { ...snap, sessions, settings: settings ?? null, refresh: store.refresh };
}
