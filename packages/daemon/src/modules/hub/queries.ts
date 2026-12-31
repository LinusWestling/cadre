import {
  type AgentBackendInfo,
  type AgentBackendRow,
  type AgentProviderRow,
  type AgentUsageRow,
  type ApprovalMode,
  type BackendId,
  type ChildPermission,
  type HubSessionRow,
  type HubToolInput,
  type ListAgentsResult,
  type LoginNeededRow,
  type PermissionRequest,
  PROVIDERS,
  type ProviderId,
  type ProviderUsage,
  type SessionSummary,
} from '@aieditor/shared';
import type { SessionRegistry } from '../sessions/registry.ts';
import { HubToolError } from './error.ts';
import type { HubDeps } from './service.ts';
import { renderTranscript } from './transcript.ts';

/** For agents: the session waits for the user's login, and since when. */
export function loginNeeded(s: SessionSummary): { login_needed?: LoginNeededRow } {
  if (s.state !== 'login-needed') return {};
  return { login_needed: { provider: s.provider, since: s.loginNeededAt ?? s.updatedAt } };
}

/**
 * May the parent agent of the session that asks answer this? Never a question or a limit raise: those are the
 * user's. Kimi only with the owner override (D33 → D39).
 */
export function parentMayAnswer(deps: HubDeps, p: PermissionRequest): boolean {
  if (p.questions || p.limitRaise) return false;
  const s = deps.sessions.get(p.sessionId);
  return !!s?.parentId && (s.provider !== 'kimi' || deps.kimiAgentApproval?.() === true);
}

/** Permission requests of the caller's own children that an agent may answer. */
export function childPermissions(deps: HubDeps, caller: SessionSummary): ChildPermission[] {
  return deps.sessions
    .permissions()
    .filter((p) => deps.sessions.get(p.sessionId)?.parentId === caller.id && parentMayAnswer(deps, p))
    .map((p) => ({
      request_id: p.id,
      session_id: p.sessionId,
      title: p.title,
      kind: p.kind,
      detail: p.detail,
      options: p.options.map((o) => ({ id: o.id, kind: o.kind, label: o.label })),
    }));
}

export async function listSessions(deps: HubDeps, caller: SessionSummary) {
  const rows: HubSessionRow[] = [];
  const label = worktreeLabels(deps);
  for (const s of deps.sessions.list({ repoId: caller.repoId })) {
    rows.push({
      session_id: s.id,
      title: s.title,
      provider: s.provider,
      backend: s.backend,
      ...(s.model ? { model: s.model } : {}),
      ...(s.effort ? { effort: s.effort } : {}),
      state: s.state,
      ...(s.parentId ? { parent_id: s.parentId } : {}),
      depth: s.depth,
      worktree: await label(s),
      ...(s.statusLine ? { status: s.statusLine } : {}),
      ...(s.usagePause?.resetsAt ? { resets_at: s.usagePause.resetsAt } : {}),
      ...loginNeeded(s),
      ...(s.id === caller.id ? { you: true } : {}),
    });
  }
  return { sessions: rows };
}

/** Can a new session start on this backend right now? */
function isUsable(i: AgentBackendInfo): boolean {
  return i.installed && !i.error && i.login.status !== 'signed-out' && i.login.status !== 'expired';
}

function whyUnavailable(i: AgentBackendInfo): string {
  if (!i.installed) return 'not installed';
  if (i.error) return `installed but failing (${i.error.slice(0, 120)})`;
  if (i.login.status === 'signed-out' || i.login.status === 'expired')
    return `signed out (${i.login.status})`;
  return 'unavailable';
}

/** What exists and works, in words an agent can act on: shown in every spawn refusal. */
function availableText(infos: AgentBackendInfo[]): string {
  const ok = (Object.keys(PROVIDERS) as ProviderId[])
    .map((p) => {
      const b = infos.filter((i) => i.provider === p && isUsable(i)).map((i) => i.backend);
      return b.length ? `${p} (${b.join(', ')})` : null;
    })
    .filter(Boolean);
  return ok.length
    ? `Available now: ${ok.join('; ')}. Call list_agents for models and efforts.`
    : 'No agent is available right now.';
}

/**
 * Check provider / backend / effort against what is installed and signed in, before any approval card.
 * A provider the registry knows no backend of at all is not judged (nothing to compare with).
 */
export async function checkTarget(
  sessions: SessionRegistry,
  input: {
    provider: ProviderId;
    backend?: BackendId | undefined;
    effort?: string | undefined;
  },
): Promise<BackendId | undefined> {
  const infos = await sessions.probeAll();
  const label = PROVIDERS[input.provider].label;
  if (input.backend && !PROVIDERS[input.provider].backends.includes(input.backend))
    throw new HubToolError(
      `refused: ${input.backend} is not a ${label} backend (${PROVIDERS[input.provider].backends.join(', ')}). ${availableText(infos)}`,
    );
  const mine = infos.filter((i) => i.provider === input.provider);
  if (mine.length === 0) return input.backend;
  const pool = input.backend ? mine.filter((i) => i.backend === input.backend) : mine;
  const usable = pool.filter(isUsable);
  const chosen = usable.find((i) => i.login.status === 'signed-in') ?? usable[0];
  if (!chosen) {
    const reasons = pool.map((i) => `${i.backend}: ${whyUnavailable(i)}`).join('; ');
    throw new HubToolError(
      `refused: ${input.backend ?? label} is not available (${reasons || 'not installed'}). ${availableText(infos)}`,
    );
  }
  if (input.effort && chosen.efforts && !chosen.efforts.includes(input.effort))
    throw new HubToolError(
      `refused: ${chosen.backend} takes these effort levels: ${chosen.efforts.join(', ')} (not "${input.effort}").`,
    );
  return input.backend;
}

/** An automation runs unattended: a mode its agent lacks would fail every run, so say so while someone listens. */
export async function checkMode(
  sessions: SessionRegistry,
  input: { provider: ProviderId; backend?: BackendId | undefined; mode: ApprovalMode | 'default' },
): Promise<void> {
  const usable = (await sessions.probeAll()).filter(
    (i) => i.provider === input.provider && (!input.backend || i.backend === input.backend) && isUsable(i),
  );
  const chosen = usable.find((i) => i.login.status === 'signed-in') ?? usable[0];
  if (chosen?.modes.find((m) => m.mode === input.mode)?.native === null)
    throw new HubToolError(
      `refused: ${chosen.backend} has no ${input.mode} mode. It has: ${chosen.modes
        .filter((m) => m.native !== null)
        .map((m) => m.mode)
        .join(', ')}, or default.`,
    );
}

/** Pure: a provider's plan windows for list_agents, or nothing when the CLI reported none. */
export function usageRow(u: ProviderUsage | undefined): AgentUsageRow | undefined {
  if (!u || (u.windows.length === 0 && !u.limitHit)) return undefined;
  return {
    ...(u.windows[0]?.asOf ? { as_of: u.windows[0].asOf } : {}),
    windows: u.windows.map((w) => ({
      id: w.id,
      label: w.label,
      used_pct: w.usedPct,
      ...(w.stale ? { stale: true } : {}),
      ...(w.resetsAt ? { resets_at: w.resetsAt } : {}),
    })),
    ...(u.limitHit
      ? {
          limit_hit: {
            window: u.limitHit.windowId,
            ...(u.limitHit.resetsAt ? { resets_at: u.limitHit.resetsAt } : {}),
          },
        }
      : {}),
  };
}

export async function listAgents(
  sessions: SessionRegistry,
  usage: () => ProviderUsage[] = () => [],
  cachedOnly = false,
): Promise<ListAgentsResult> {
  const infos = await sessions.probeAll();
  // Models (and, for ACP agents, effort levels) come from a probe that can take a few seconds.
  if (!cachedOnly)
    await Promise.all(
      infos
        .filter(isUsable)
        .map((i) =>
          Promise.race([
            sessions.models(i.backend).catch(() => []),
            new Promise((r) => setTimeout(r, 20_000).unref()),
          ]),
        ),
    );
  const fresh = cachedOnly ? infos : await sessions.probeAll();
  const limits = usage();
  const providers: AgentProviderRow[] = (Object.keys(PROVIDERS) as ProviderId[]).map((provider) => {
    const backends: AgentBackendRow[] = PROVIDERS[provider].backends.map((backend) => {
      const i = fresh.find((x) => x.backend === backend);
      const available = i ? isUsable(i) : false;
      return {
        backend,
        installed: Boolean(i?.installed),
        login: i?.login.status ?? 'unknown',
        available,
        models: (i?.models ?? []).map((m) => ({
          id: m.id,
          label: m.label,
          ...(m.description ? { description: m.description } : {}),
        })),
        efforts: i?.efforts ?? [],
        ...(!available ? { note: i ? whyUnavailable(i) : 'not installed' } : {}),
      };
    });
    const def =
      backends.find((b) => b.available && b.login === 'signed-in') ?? backends.find((b) => b.available);
    const waiting = sessions
      .list()
      .filter((s) => s.provider === provider && s.state === 'login-needed' && !s.archived);
    const since = waiting.flatMap((s) => s.loginNeededAt ?? []).sort()[0];
    const plan = usageRow(limits.find((u) => u.provider === provider));
    return {
      provider,
      label: PROVIDERS[provider].label,
      available: backends.some((b) => b.available),
      ...(def ? { default_backend: def.backend } : {}),
      backends,
      ...(since ? { login_needed: { since, sessions: waiting.length } } : {}),
      ...(plan ? { usage: plan } : {}),
    };
  });
  return {
    providers,
    model_guide:
      'Use each CLI’s model descriptions first. Small or fast models suit focused edits and lookups but may miss cross-file constraints. General coding models suit implementation and testing. Deep reasoning and higher effort suit ambiguous failures, design and review but cost time and quota. Prefer the latest suitable available model. Check login, limits and supported effort. Unknown usage is not spare capacity.',
  };
}

/**
 * Worktree labels for one listing. Sessions often share a checkout, and every branch read starts git, so each
 * repo and checkout is looked up once. Not kept between calls: a branch can change at any time.
 */
function worktreeLabels(deps: HubDeps) {
  const mains = new Map<string, Promise<string | null>>();
  const branches = new Map<string, Promise<string | null>>();
  const once = (seen: typeof mains, key: string, read: (key: string) => Promise<string | null>) => {
    let value = seen.get(key);
    if (!value) {
      value = read(key).catch(() => null);
      seen.set(key, value);
    }
    return value;
  };
  return async (s: SessionSummary): Promise<string> => {
    const main = await once(mains, s.repoId, (id) => deps.worktrees.mainPathOf(id));
    if (main && main === s.worktreePath) return 'main checkout';
    return (await once(branches, s.worktreePath, (p) => deps.worktrees.branchOf(p))) ?? s.worktreePath;
  };
}

export function readSession(
  sessions: SessionRegistry,
  t: SessionSummary,
  input: HubToolInput<'read_session'>,
) {
  const items = sessions.items(t.id);
  const last = items.slice(-(input.last ?? 100));
  return {
    session_id: t.id,
    title: t.title,
    transcript: renderTranscript(last, (id) => sessions.get(id)?.title ?? id),
    items: last.length,
  };
}
