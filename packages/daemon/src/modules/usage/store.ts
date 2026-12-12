import {
  type AgentBackendInfo,
  APP_NAME,
  type BackendId,
  PROVIDERS,
  type ProviderId,
  type ProviderUsage,
  type SessionUsage,
  type UsageWindow,
} from '@aieditor/shared';
import type { EventBus } from '../../core/events.ts';
import type { SessionRegistry } from '../sessions/registry.ts';
import { hasData, type UsageReport } from './report.ts';

/** Injectable time source (tests drive it by hand). Timers must not keep the daemon alive. */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];
/** Reports of sessions the registry no longer knows are ignored after this. */
const STALE_MS = 12 * 60 * 60 * 1000;
/** At most 4 `usage.updated` per provider per second. */
const EMIT_GAP_MS = 250;

const UNAVAILABLE: Record<ProviderId, string> = {
  claude: 'Claude Code reports usage in its status line after the first response; none has arrived yet.',
  codex: 'Codex has not reported usage yet.',
  gemini: 'Gemini reports token counts only, and none have arrived yet.',
  kimi: 'Kimi Code has not reported usage yet.',
  minimax: 'MiniMax Code has not reported plan limits or session context yet.',
};

/** Latest data of one source for one session (fields merge: a report only replaces what it carries). */
interface Entry {
  provider: ProviderId;
  backend: BackendId;
  sessionId: string;
  source: UsageReport['source'];
  /** Status-line files can predate their session: they only count once the session exists. */
  needsSession: boolean;
  at: number;
  windows?: { list: UsageWindow[]; at: number };
  context?: { v: NonNullable<UsageReport['context']>; at: number };
  cache?: { v: 'warm' | 'cold'; at: number; expiresAt?: string; ttlSec?: number };
  spend?: { v: NonNullable<UsageReport['spend']>; at: number };
}

/**
 * Aggregates per-session reports into one `ProviderUsage` per provider and emits `usage.updated`
 * when something changed. Holds only what CLIs reported; never estimates.
 */
export class UsageStore {
  #entries = new Map<string, Entry>();
  #limits = new Map<ProviderId, { hit: NonNullable<UsageReport['limitHit']>; at: number }>();
  #login = new Map<BackendId, AgentBackendInfo>();
  #lastSent = new Map<ProviderId, string>();
  #lastEmitAt = new Map<ProviderId, number>();
  #pending = new Map<ProviderId, unknown>();
  #expiryTimer: unknown = null;
  #since: number;
  readonly sessions: Pick<SessionRegistry, 'get' | 'probeAll'>;
  readonly bus: Pick<EventBus, 'emit'> | null;
  readonly clock: Clock;

  constructor(
    sessions: Pick<SessionRegistry, 'get' | 'probeAll'>,
    bus: Pick<EventBus, 'emit'> | null,
    clock: Clock = realClock,
  ) {
    this.sessions = sessions;
    this.bus = bus;
    this.clock = clock;
    this.#since = clock.now();
    // Baseline: a provider with nothing reported is not announced until something changes.
    for (const p of PROVIDER_IDS) this.#lastSent.set(p, JSON.stringify(this.build(p)));
  }

  /**
   * Record one report for a session. `at` defaults to now (status-line files pass their mtime).
   * `keepLimit`: the report is not agent activity (an account read), so it clears a limit only with a fresh reading of that window.
   */
  report(
    s: { sessionId: string; provider: ProviderId; backend: BackendId },
    r: UsageReport,
    opts: { at?: number; needsSession?: boolean; keepLimit?: boolean } = {},
  ): void {
    const at = opts.at ?? this.clock.now();
    const key = `${r.source}:${s.sessionId}`;
    const e: Entry = this.#entries.get(key) ?? {
      ...s,
      source: r.source,
      needsSession: opts.needsSession ?? false,
      at,
    };
    if (at < e.at) return; // older file content than we already have
    e.at = at;
    e.backend = s.backend;
    if (r.windows) e.windows = { list: r.windows, at };
    if (r.context) e.context = { v: r.context, at };
    if (r.cache)
      e.cache = {
        v: r.cache,
        at,
        ...(r.cacheExpiresAt ? { expiresAt: r.cacheExpiresAt } : {}),
        ...(r.cacheTtlSec ? { ttlSec: r.cacheTtlSec } : {}),
      };
    if (r.spend) e.spend = { v: r.spend, at };
    this.#entries.set(key, e);
    // An explicit limit is set by a report that carries one and cleared by a later report without.
    const previous = this.#limits.get(s.provider);
    if (r.limitHit) this.#limits.set(s.provider, { hit: r.limitHit, at });
    else if (previous && at > previous.at) {
      const room = r.windows?.some(
        (w) =>
          w.id === previous.hit.windowId &&
          w.usedPct !== null &&
          w.usedPct < 100 &&
          (!previous.hit.resetsAt ||
            at >= Date.parse(previous.hit.resetsAt) ||
            Boolean(w.resetsAt && Date.parse(w.resetsAt) > Date.parse(previous.hit.resetsAt))),
      );
      if (opts.keepLimit ? room : hasData(r)) this.#limits.delete(s.provider);
    }
    this.changed(s.provider);
  }

  /** Login/plan per backend from `probeAll()`. A registry that throws leaves login unknown. */
  async refreshLogin(force = false): Promise<void> {
    try {
      const infos = await this.sessions.probeAll(force);
      for (const i of infos) this.#login.set(i.backend, i);
    } catch {
      // not implemented / probe failed: login stays as it was (unknown at first)
    }
    for (const p of PROVIDER_IDS) this.changed(p);
  }

  snapshot(): ProviderUsage[] {
    return PROVIDER_IDS.map((p) => this.build(p));
  }

  build(provider: ProviderId): ProviderUsage {
    const now = this.clock.now();
    const live = [...this.#entries.values()].filter((e) => {
      if (e.provider !== provider) return false;
      if (this.sessions.get(e.sessionId)) return true;
      return !e.needsSession && now - e.at < STALE_MS;
    });
    const latest = <K extends 'windows' | 'context' | 'cache' | 'spend'>(k: K) =>
      live.filter((e) => e[k]).sort((a, b) => (b[k]?.at ?? 0) - (a[k]?.at ?? 0))[0]?.[k];

    const last = [...live].sort((a, b) => b.at - a.at)[0];
    const backend = last?.backend ?? this.#defaultBackend(provider);
    const info = this.#login.get(backend);
    const login = info?.login ?? { status: 'unknown' as const, method: null };
    const apiKey = login.method === 'api-key';

    // Window set = the most recent source that reported windows; expired windows are dropped.
    const reading = latest('windows');
    const windows = (reading?.list ?? []).filter((w) => !w.resetsAt || Date.parse(w.resetsAt) > now);

    const bySession: Record<string, SessionUsage> = {};
    for (const e of live) {
      if (
        !this.sessions.get(e.sessionId) ||
        !(e.context || e.cache || (apiKey && e.spend?.v.session !== undefined))
      )
        continue;
      const su: SessionUsage = bySession[e.sessionId] ?? { updatedAt: new Date(e.at).toISOString() };
      if (e.context) su.context = e.context.v;
      if (e.cache) {
        su.cache = e.cache.v;
        if (e.cache.expiresAt) su.cacheExpiresAt = e.cache.expiresAt;
        if (e.cache.ttlSec) su.cacheTtlSec = e.cache.ttlSec;
      }
      if (apiKey && e.spend?.v.session !== undefined) su.spend = e.spend.v.session;
      if (e.at > Date.parse(su.updatedAt)) su.updatedAt = new Date(e.at).toISOString();
      bySession[e.sessionId] = su;
    }

    const out: ProviderUsage = {
      provider,
      backend,
      source: last?.source ?? 'none',
      available: false,
      login: { ...login },
      windows,
      ...(reading ? { windowsUpdatedAt: new Date(reading.at).toISOString() } : {}),
      updatedAt: new Date(last?.at ?? this.#since).toISOString(),
    };
    const logins = PROVIDERS[provider].backends.flatMap((b) => {
      const i = this.#login.get(b);
      return i?.installed && i.login.status !== 'unknown' ? [{ backend: b, ...i.login }] : [];
    });
    if (logins.length > 1) out.logins = logins;
    const context = latest('context')?.v;
    if (context) out.context = context;
    const cacheE = latest('cache');
    if (cacheE) {
      out.cache = cacheE.v;
      if (cacheE.expiresAt) out.cacheExpiresAt = cacheE.expiresAt;
      if (cacheE.ttlSec) out.cacheTtlSec = cacheE.ttlSec;
    }
    const spend = latest('spend')?.v;
    if (spend && apiKey) out.spend = spend;
    const limitHit = this.#limitHit(provider, windows, now);
    if (limitHit) out.limitHit = limitHit;
    if (Object.keys(bySession).length) out.bySession = bySession;

    out.available = Boolean(
      windows.length || out.context || out.cache || out.spend || out.limitHit || out.bySession,
    );
    if (!out.available) {
      out.unavailableReason =
        info?.installed === false && provider === 'minimax'
          ? 'MiniMax Code is not installed'
          : backend === 'antigravity-acp'
            ? `Antigravity does not report usage to ${APP_NAME}, so there is nothing to show.`
            : UNAVAILABLE[provider];
    }
    return out;
  }

  /** Explicit report (until its reset passes or a later report clears it), else a window at ≥ 100 % with a future reset. */
  #limitHit(provider: ProviderId, windows: UsageWindow[], now: number): ProviderUsage['limitHit'] {
    const explicit = this.#limits.get(provider)?.hit;
    if (explicit && (!explicit.resetsAt || Date.parse(explicit.resetsAt) > now)) return { ...explicit };
    const full = windows.find((w) => w.usedPct !== null && w.usedPct >= 100 && w.resetsAt);
    return full ? { windowId: full.id, resetsAt: full.resetsAt! } : undefined;
  }

  #defaultBackend(provider: ProviderId): BackendId {
    const backends = PROVIDERS[provider].backends;
    return (
      backends.find((b) => this.#login.get(b)?.login.status === 'signed-in') ??
      backends.find((b) => this.#login.get(b)?.installed) ??
      backends[0]!
    );
  }

  /** Re-evaluate a provider and emit if its snapshot changed (coalesced to ≤ 4/s). Also re-arms the expiry timer. */
  changed(provider: ProviderId): void {
    this.#armExpiry();
    if (this.#pending.has(provider)) return;
    const wait = (this.#lastEmitAt.get(provider) ?? -Infinity) + EMIT_GAP_MS - this.clock.now();
    if (wait <= 0) {
      this.#flush(provider);
      return;
    }
    this.#pending.set(
      provider,
      this.clock.setTimeout(() => {
        this.#pending.delete(provider);
        this.#flush(provider);
      }, wait),
    );
  }

  #flush(provider: ProviderId): void {
    const u = this.build(provider);
    const json = JSON.stringify(u);
    if (this.#lastSent.get(provider) === json) return;
    this.#lastSent.set(provider, json);
    this.#lastEmitAt.set(provider, this.clock.now());
    this.bus?.emit('usage.updated', u);
  }

  /** One timer at the earliest future reset among windows and limits; when it fires, everything is re-evaluated. */
  #armExpiry(): void {
    if (this.#expiryTimer !== null) this.clock.clearTimeout(this.#expiryTimer);
    this.#expiryTimer = null;
    const now = this.clock.now();
    let next = Infinity;
    const consider = (iso?: string) => {
      const t = iso ? Date.parse(iso) : Number.NaN;
      if (t > now && t < next) next = t;
    };
    for (const e of this.#entries.values()) for (const w of e.windows?.list ?? []) consider(w.resetsAt);
    for (const l of this.#limits.values()) consider(l.hit.resetsAt);
    if (next === Infinity) return;
    // +1 ms so `resetsAt > now` is false when it fires. Cap to keep within setTimeout's range.
    this.#expiryTimer = this.clock.setTimeout(
      () => {
        this.#expiryTimer = null;
        for (const p of PROVIDER_IDS) this.changed(p);
      },
      Math.min(next - now + 1, 2 ** 31 - 1),
    );
  }

  dispose(): void {
    if (this.#expiryTimer !== null) this.clock.clearTimeout(this.#expiryTimer);
    for (const h of this.#pending.values()) this.clock.clearTimeout(h);
    this.#pending.clear();
  }
}
