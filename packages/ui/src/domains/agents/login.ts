import {
  type AgentBackendInfo,
  APP_NAME,
  type BackendId,
  PROVIDERS,
  type ProviderId,
  type SessionSummary,
} from '@aieditor/shared';

export type LoginNotice =
  | {
      kind: 'needed';
      provider: ProviderId;
      backend: BackendId;
      count: number;
      since: string;
      expiresAt?: string;
    }
  | { kind: 'expiring'; provider: ProviderId; backend: BackendId; expiresAt: string };

const DAY_MS = 24 * 60 * 60 * 1000;

/** One provider login notice: current interruptions first, then logins that run out within 24 hours. */
export function loginNotices(
  sessions: SessionSummary[],
  agents: AgentBackendInfo[],
  now: number,
): LoginNotice[] {
  const waiting = sessions.filter(
    (s) => s.state === 'login-needed' && !s.archived && s.origin !== 'subagent',
  );
  const byProvider = new Map<ProviderId, SessionSummary[]>();
  for (const s of waiting) byProvider.set(s.provider, [...(byProvider.get(s.provider) ?? []), s]);
  const needed: LoginNotice[] = [...byProvider].map(([provider, list]) => {
    const first = [...list].sort((a, b) =>
      (a.loginNeededAt ?? a.updatedAt).localeCompare(b.loginNeededAt ?? b.updatedAt),
    )[0] as SessionSummary;
    const info = agents.find((a) => a.backend === first.backend);
    return {
      kind: 'needed',
      provider,
      backend: first.backend,
      count: list.length,
      since: first.loginNeededAt ?? first.updatedAt,
      ...(info?.login.expiresAt ? { expiresAt: info.login.expiresAt } : {}),
    };
  });
  needed.sort((a, b) => (a.kind === 'needed' && b.kind === 'needed' ? a.since.localeCompare(b.since) : 0));

  const interrupted = new Set(sessions.filter((s) => s.state === 'login-needed').map((s) => s.provider));
  const expiring = agents
    .filter((a) => {
      if (interrupted.has(a.provider) || a.login.status !== 'signed-in' || !a.login.expiresAt) return false;
      const left = Date.parse(a.login.expiresAt) - now;
      return Number.isFinite(left) && left > 0 && left < DAY_MS;
    })
    .sort((a, b) => (a.login.expiresAt ?? '').localeCompare(b.login.expiresAt ?? ''));
  const seen = new Set<ProviderId>();
  const upcoming: LoginNotice[] = [];
  for (const info of expiring) {
    if (seen.has(info.provider) || !info.login.expiresAt) continue;
    seen.add(info.provider);
    upcoming.push({
      kind: 'expiring',
      provider: info.provider,
      backend: info.backend,
      expiresAt: info.login.expiresAt,
    });
  }
  return [...needed, ...upcoming];
}

export function loginNoticeText(notice: LoginNotice, now = new Date()): string {
  const label = PROVIDERS[notice.provider].label;
  if (notice.kind === 'needed')
    return `${label} needs you to log in. ${notice.count} session${notice.count === 1 ? ' is' : 's are'} paused.`;
  const at = new Date(notice.expiresAt);
  const today = at.toDateString() === now.toDateString();
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${label}'s login runs out ${today ? 'today' : 'tomorrow'} at ${time}. Log in now so your agents are not interrupted.`;
}

export const loginExpiryKey = (provider: ProviderId): string => `${APP_NAME}.loginExpiry.${provider}`;

export const loginNoticeDismissed = (notice: LoginNotice, dismissedExpiry: string): boolean =>
  notice.kind === 'expiring' && notice.expiresAt === dismissedExpiry;
