import {
  type AgentBackendInfo,
  APP_NAME,
  type ApprovalMode,
  type BackendId,
  PROVIDERS,
  type ProviderId,
  type Settings,
} from '@aieditor/shared';
import { useMemo, useSyncExternalStore } from 'react';
import { readPref, subscribePref, writePref } from '../../design/hooks/usePref.ts';
import { clampEffort } from './effort.ts';
import { providerStatus } from './providerStatus.ts';

/* The agent · model · effort · permission mode picked by hand for new sessions, kept per provider in localStorage. */
const PICK_KEY = `${APP_NAME}.agentPick`;
const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];

type Pick = {
  /** Null represents an explicit reset to the backend’s CLI default. */
  model?: string | null;
  effort?: string;
  /** Last effort used with each model. */
  efforts?: Record<string, string>;
  /** Backend chosen by hand under Advanced. */
  backend?: BackendId;
  /** Last permission mode picked for this provider. */
  mode?: ApprovalMode;
};
type Stored = { provider?: ProviderId; picks: Partial<Record<ProviderId, Pick>> };

/** Agent, backend, model and effort requested for a new draft. */
export interface DraftPreset {
  provider: ProviderId;
  backend?: BackendId | undefined;
  model?: string | undefined;
  effort?: string | undefined;
}

/** Preselect another harness in a new draft, restoring its model's last supported effort. */
export function newChatPreset(
  provider: ProviderId,
  model: string | undefined,
  info: AgentBackendInfo | undefined,
): DraftPreset {
  const last = lastPickFor(provider);
  const wanted =
    (model ? last.efforts?.[model] : undefined) ?? last.effort ?? info?.defaultEffort ?? undefined;
  return {
    provider,
    backend: info?.backend,
    model,
    effort: clampEffort(wanted, info?.efforts, info?.defaultEffort),
  };
}

const rawPicks = () => readPref(PICK_KEY, 'null');
const subscribePicks = (listener: () => void) => subscribePref(PICK_KEY, listener);

function readPicks(raw = rawPicks()): Stored {
  try {
    const v = JSON.parse(raw) as {
      provider?: string;
      model?: string;
      picks?: Partial<Record<string, Pick>>;
    } | null;
    if (!v) return { picks: {} };
    const provider = v.provider && v.provider in PROVIDERS ? (v.provider as ProviderId) : undefined;
    const picks: Stored['picks'] = {};
    for (const [k, p] of Object.entries(v.picks ?? {})) if (k in PROVIDERS && p) picks[k as ProviderId] = p;
    // Older shape: { provider, model }.
    if (provider && v.model && !picks[provider]) picks[provider] = { model: v.model };
    return { ...(provider ? { provider } : {}), picks };
  } catch {
    return { picks: {} };
  }
}

/** The last provider · model · effort the user picked by hand: the default for the next new chat. */
export function lastPick(): { provider?: ProviderId; model?: string; effort?: string } {
  const s = readPicks();
  if (!s.provider) return {};
  const { model, ...pick } = s.picks[s.provider] ?? {};
  return { provider: s.provider, ...pick, ...(model ? { model } : {}) };
}

/** The last model · effort · permission mode picked for one provider. */
export function lastPickFor(provider: ProviderId): Pick {
  return readPicks().picks[provider] ?? {};
}

export function useLastPickFor(provider: ProviderId): Pick {
  const raw = useSyncExternalStore(subscribePicks, rawPicks, rawPicks);
  return useMemo(() => readPicks(raw).picks[provider] ?? {}, [provider, raw]);
}

/** Clear only the remembered approval mode. */
export function clearRememberedModes(providers: Iterable<ProviderId>) {
  const stored = readPicks();
  let changed = false;
  for (const provider of providers) {
    const pick = stored.picks[provider];
    if (!pick?.mode) continue;
    delete pick.mode;
    changed = true;
  }
  if (changed) writePref(PICK_KEY, JSON.stringify(stored));
}

/** Remember a manual pick so the next new chat starts on it. */
export function rememberPick(provider: ProviderId, model: string | undefined, effort: string | undefined) {
  try {
    const s = readPicks();
    const prev = s.picks[provider] ?? {};
    const next: Pick = { ...prev, model: model ?? null, ...(effort ? { effort } : {}) };
    if (model && effort) next.efforts = { ...prev.efforts, [model]: effort };
    writePref(PICK_KEY, JSON.stringify({ provider, picks: { ...s.picks, [provider]: next } }));
  } catch {}
}

/** Remember a manual permission-mode pick without changing the provider or model defaults. */
export function rememberMode(provider: ProviderId, mode: ApprovalMode) {
  try {
    const s = readPicks();
    const prev = s.picks[provider] ?? {};
    const next: Pick = { ...prev, mode };
    writePref(PICK_KEY, JSON.stringify({ ...s, picks: { ...s.picks, [provider]: next } }));
  } catch {}
}

/** Remember the backend override and reset this provider to that backend’s CLI default model. */
export function rememberBackend(provider: ProviderId, backend: BackendId | undefined) {
  try {
    const s = readPicks();
    const { backend: _, ...prev } = s.picks[provider] ?? {};
    const next: Pick = { ...prev, model: null, ...(backend ? { backend } : {}) };
    writePref(PICK_KEY, JSON.stringify({ ...s, picks: { ...s.picks, [provider]: next } }));
  } catch {}
}

/**
 * The backend a new chat of `provider` starts on: the one chosen by hand under Advanced while it is installed,
 * else the provider's best one (providerStatus).
 */
export function draftBackend(
  provider: ProviderId,
  agents: AgentBackendInfo[] | null,
  chosen: BackendId | undefined,
): AgentBackendInfo | undefined {
  return (
    agents?.find((a) => a.provider === provider && a.backend === chosen && a.installed) ??
    agents?.find((a) => a.backend === providerStatus(provider, agents).backend)
  );
}

/** Resolve the defaults after selecting the harness. Last used gives remembered choices precedence. */
export function draftDefaults(
  last: Pick,
  info: AgentBackendInfo | undefined,
  settings: Settings | undefined,
  hidden: ReadonlySet<string>,
) {
  const config = info && settings?.backends[info.backend];
  const lastModel = last.model && !hidden.has(last.model) ? last.model : undefined;
  const preferred =
    config?.defaultModel && !hidden.has(config.defaultModel) ? config.defaultModel : undefined;
  const rememberedFirst = !settings?.defaultProvider;
  const model =
    rememberedFirst && last.model !== undefined && (last.model === null || lastModel)
      ? lastModel
      : (preferred ?? lastModel);
  const previousEffort = (model ? last.efforts?.[model] : undefined) ?? last.effort;
  const effort =
    (rememberedFirst
      ? (previousEffort ?? config?.defaultEffort)
      : (config?.defaultEffort ?? previousEffort)) ?? info?.defaultEffort;
  return { model, effort };
}

/** The configured provider if ready, then the last manual pick, then the first ready harness. */
export function draftProvider(
  agents: Parameters<typeof providerStatus>[1],
  defaultProvider: ProviderId | null | undefined,
  settings?: Settings,
): ProviderId {
  const last = lastPick().provider;
  const ok = (p: ProviderId | null | undefined): p is ProviderId =>
    !!p && providerStatus(p, agents, settings).ok;
  return [defaultProvider, last].find(ok) ?? PROVIDER_IDS.find(ok) ?? 'claude';
}
