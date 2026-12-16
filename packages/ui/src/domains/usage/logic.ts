import {
  type AgentBackendInfo,
  type ChatItem,
  type PlanEntry,
  PROVIDERS,
  type ProviderId,
  type ProviderUsage,
  type SessionSummary,
  type UsageWindow,
} from '@aieditor/shared';

export type UsageUrgency = 'limit' | 'warning' | 'sign-in' | 'normal';

export interface InstalledUsageRow {
  provider: ProviderId;
  usage: ProviderUsage | undefined;
  backends: AgentBackendInfo[];
  urgency: UsageUrgency;
  highestPct: number;
  resetsAt: string | undefined;
}

const providerIds = () => Object.keys(PROVIDERS) as ProviderId[];
const time = (iso: string | undefined) => {
  const value = iso ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(value) ? 0 : value;
};

/** The open session wins; without one, use the provider of the most recently active session. */
export function selectUsageProvider({
  sessionId,
  provider,
  sessions,
  usage,
}: {
  sessionId?: string | undefined;
  provider?: ProviderId | undefined;
  sessions: readonly SessionSummary[];
  usage: readonly ProviderUsage[];
}): ProviderId {
  const open = sessionId ? sessions.find((s) => s.id === sessionId) : undefined;
  if (open) return open.provider;
  if (sessionId && provider) return provider;
  const recent = [...sessions].sort((a, b) => time(b.updatedAt) - time(a.updatedAt))[0];
  if (recent) return recent.provider;
  if (provider) return provider;
  const reported = [...usage].sort((a, b) => time(b.updatedAt) - time(a.updatedAt))[0];
  return reported?.provider ?? providerIds()[0]!;
}

/**
 * A reading that is only old is shown with its last number until the window resets, marked `stale`. The daemon
 * sends it apart from `usedPct`, because nothing may be decided on it there.
 */
export function withLastReading(u: ProviderUsage): ProviderUsage {
  if (!u.windows.some((w) => w.usedPct === null && w.lastPct !== undefined)) return u;
  return { ...u, windows: u.windows.map((w) => ({ ...w, usedPct: w.usedPct ?? w.lastPct ?? null })) };
}

export function usageWindowText(w: UsageWindow): string {
  return w.usedPct === null ? 'unknown' : `${Math.max(0, Math.round(w.usedPct))}%`;
}

/** Session/5-hour first, then weekly or monthly. Compact surfaces show at most the two plan windows. */
export function compactWindows(u: ProviderUsage | undefined): UsageWindow[] {
  const windows = u?.windows ?? [];
  const session = windows.find((w) => w.id === 'session');
  const rest = windows.filter((w) => w !== session);
  const rank = (w: UsageWindow) => (w.id === 'weekly' ? 0 : w.id === 'monthly' ? 1 : 2);
  return [...(session ? [session] : []), ...rest.sort((a, b) => rank(a) - rank(b))].slice(0, 2);
}

export function highestWindow(u: Pick<ProviderUsage, 'windows'> | undefined): UsageWindow | undefined {
  return u?.windows.filter((w) => w.usedPct !== null).sort((a, b) => (b.usedPct ?? 0) - (a.usedPct ?? 0))[0];
}

function urgency(u: ProviderUsage | undefined, backends: AgentBackendInfo[], warnPct: number): UsageUrgency {
  if (u?.limitHit || u?.windows.some((w) => w.usedPct !== null && w.usedPct >= 100)) return 'limit';
  if (u?.windows.some((w) => w.usedPct !== null && w.usedPct >= warnPct)) return 'warning';
  const signedIn = backends.some((b) => b.login.status === 'signed-in');
  const needsLogin = backends.some((b) => b.login.status === 'signed-out' || b.login.status === 'expired');
  return !signedIn && needsLogin ? 'sign-in' : 'normal';
}

/** Installed providers only, with every installed harness retained for the detail row. */
export function installedUsageRows(
  agents: readonly AgentBackendInfo[] | undefined,
  usage: readonly ProviderUsage[],
  warnPct: number,
): InstalledUsageRow[] {
  if (!agents) return [];
  const rank: Record<UsageUrgency, number> = { limit: 0, warning: 1, 'sign-in': 2, normal: 3 };
  return providerIds()
    .flatMap((provider) => {
      const backends = agents.filter((a) => a.provider === provider && a.installed);
      if (!backends.length) return [];
      const current = usage.find((u) => u.provider === provider);
      const highest = highestWindow(current);
      const limited = current?.limitHit
        ? current.windows.find((w) => w.id === current.limitHit?.windowId)
        : undefined;
      return [
        {
          provider,
          usage: current,
          backends,
          urgency: urgency(current, backends, warnPct),
          highestPct: highest?.usedPct ?? -1,
          resetsAt: limited?.resetsAt ?? current?.limitHit?.resetsAt ?? highest?.resetsAt,
        },
      ];
    })
    .sort(
      (a, b) =>
        rank[a.urgency] - rank[b.urgency] ||
        b.highestPct - a.highestPct ||
        (a.resetsAt ? time(a.resetsAt) : Number.POSITIVE_INFINITY) -
          (b.resetsAt ? time(b.resetsAt) : Number.POSITIVE_INFINITY),
    );
}

/** At most one quiet warning for another provider; sign-in prompts stay in the expanded list. */
export function otherProviderAlert(
  rows: readonly InstalledUsageRow[],
  activeProvider: ProviderId,
): InstalledUsageRow | undefined {
  return rows.find(
    (row) => row.provider !== activeProvider && (row.urgency === 'limit' || row.urgency === 'warning'),
  );
}

export interface PlanProgress {
  entries: PlanEntry[];
  done: number;
  total: number;
  current: number | null;
  title: string | undefined;
}

/** The newest non-empty plan item, from either native ACP plan updates or Claude's TodoWrite conversion. */
export function planProgress(items: readonly ChatItem[]): PlanProgress | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it?.kind !== 'plan') continue;
    const entries = it.entries;
    if (entries.length === 0) return undefined;
    const done = entries.filter((e) => e.status === 'completed').length;
    let current: number | null = entries.findIndex((e) => e.status === 'in_progress');
    if (current < 0) current = entries.findIndex((e) => e.status !== 'completed');
    const cur = current >= 0 ? entries[current] : undefined;
    return {
      entries,
      done,
      total: entries.length,
      current: cur ? current : null,
      title: cur ? (cur.status === 'in_progress' ? (cur.activeForm ?? cur.content) : cur.content) : undefined,
    };
  }
  return undefined;
}

export function planStepText(plan: PlanProgress | undefined): string | undefined {
  if (!plan || plan.current === null || !plan.title) return undefined;
  return `Step ${plan.current + 1}/${plan.total} · ${plan.title}`;
}
