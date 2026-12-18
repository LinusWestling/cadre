import { type AgentBackendInfo, PROVIDER_IDS, type ProviderId, type ProviderUsage } from '@aieditor/shared';
import { setupReady } from '../onboarding/logic.ts';
import { fmtResetAt } from '../usage/format.ts';
import { highestWindow } from '../usage/logic.ts';

export const ROLES = ['Build', 'Review', 'Plan'] as const;
export type AgentRole = (typeof ROLES)[number];
export type Preferences = {
  preferred: Partial<Record<AgentRole, ProviderId>>;
  reserves: Partial<Record<ProviderId, number>>;
};

export function parsePreferences(raw: string): Preferences {
  const preferred: Preferences['preferred'] = {};
  const reserves: Preferences['reserves'] = {};
  try {
    const saved = JSON.parse(raw) as Preferences;
    for (const role of ROLES) {
      const p = saved?.preferred?.[role];
      if (p && PROVIDER_IDS.includes(p)) preferred[role] = p;
    }
    for (const p of PROVIDER_IDS) {
      const pct = saved?.reserves?.[p];
      if (pct !== undefined && Number.isInteger(pct) && pct > 0 && pct <= 100) reserves[p] = pct;
    }
  } catch {
    // Invalid local storage leaves suggestions at their defaults.
  }
  return { preferred, reserves };
}

function capacity(usage: ProviderUsage | undefined, now: number) {
  const current = (reset?: string) => !reset || Date.parse(reset) > now;
  const until = (reset?: string) => (reset ? ` until ${fmtResetAt(reset, new Date(now))}` : '');
  const hit = usage?.limitHit;
  if (hit && current(hit.resetsAt)) {
    return { left: 0, text: `Limit reached${until(hit.resetsAt)}` };
  }
  // The usage store can supply the last reading for display even after it went stale.
  const window = usage?.available
    ? highestWindow({ windows: usage.windows.filter((w) => !w.stale && current(w.resetsAt)) })
    : undefined;
  if (window?.usedPct == null) return { left: null, text: 'usage unavailable' };
  const left = Math.max(0, 100 - window.usedPct);
  const pct = left > 0 && left < 1 ? '<1' : Math.floor(left);
  const period = window.resetsAt ? until(window.resetsAt) : ` · ${window.label}`;
  return { left, text: `${pct}% left${period}` };
}

/** A hint only. The caller owns the selection and the provider order stays stable during live updates. */
export function agentChoices(
  providers: readonly ProviderId[],
  infoFor: (p: ProviderId) => AgentBackendInfo | undefined,
  usage: readonly ProviderUsage[],
  role: AgentRole,
  prefs: Preferences,
  now: number,
) {
  const rows = providers.map((provider) => {
    const info = infoFor(provider);
    const preferred = prefs.preferred[role] === provider;
    const reserve = prefs.reserves[provider] ?? 0;
    // The alternate backend may use an entirely different account or an API key.
    const reading = usage.find((u) => u.provider === provider && u.backend === info?.backend);
    const { left, text } = capacity(reading, now);
    const below = left !== null && left < reserve;
    const ready = setupReady(info) && !info?.error;
    const status = !info?.installed
      ? 'Unavailable'
      : info.login.status === 'signed-out'
        ? 'Signed out'
        : info.login.status === 'expired'
          ? 'Login expired'
          : info.error
            ? 'Check failed'
            : info.login.status === 'unknown'
              ? 'Sign-in unknown'
              : 'Signed in';
    const reason = [
      preferred ? `Your ${role.toLowerCase()} preference` : '',
      !ready || left === null ? status : '',
      info?.installed ? text : '',
      below ? `below your ${reserve}% reserve` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return { provider, preferred, left, reason, below, eligible: ready && !below && left !== 0 };
  });
  const eligible = rows.filter((r) => r.eligible);
  const suggested =
    eligible.find((r) => r.preferred) ??
    eligible.filter((r) => r.left !== null).sort((a, b) => (b.left ?? 0) - (a.left ?? 0))[0] ??
    (eligible.length === 1 ? eligible[0] : undefined);
  return rows.map((row) => ({ ...row, suggested: row === suggested }));
}
