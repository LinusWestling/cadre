import { useAgentList } from '../agents/data.ts';
import { clampEffort } from '../agents/effort.ts';
import { useHiddenModels } from '../agents/modelPrefs.ts';
import { draftBackend, draftDefaults, draftProvider, useLastPickFor } from '../agents/picks.ts';
import { backendReady } from '../agents/providerStatus.ts';
import { useDefaultMode, useSettings } from '../settings/data.ts';
import { resolveDraftMode } from './logic.ts';

/**
 * What a new session starts on when nothing is picked by hand: the same agent, backend, model, effort and
 * approval mode an untouched draft on the Agent tab shows (Settings defaults, then the last manual picks).
 * For a session started from another screen, where there is no picker.
 */
export function useNewSessionDefaults() {
  const { agents } = useAgentList();
  const { settings } = useSettings();
  const provider = draftProvider(agents, settings?.defaultProvider);
  const last = useLastPickFor(provider);
  const info = draftBackend(provider, agents, last.backend);
  // Readiness is the sent backend's own: a signed-in peer of the same provider does not make it ready.
  const status = backendReady(info);
  const { hidden } = useHiddenModels(
    provider,
    info?.backend,
    info && settings?.backends[info.backend]?.defaultModel,
  );
  const defaults = draftDefaults(last, info, settings, hidden);
  const effort = clampEffort(defaults.effort, info?.efforts, info?.defaultEffort);
  const mode = resolveDraftMode(null, last.mode, useDefaultMode(info?.backend), info?.modes);
  return {
    /** The installed agents are still being looked up. */
    loading: agents === null,
    provider,
    /** Undefined while the agents load, or when none is installed. */
    info,
    /** `ok` is false until `info`, the backend that is sent, can start a session (not installed, signed out, still checking). */
    status,
    model: defaults.model,
    /** Only a level this backend takes. */
    effort: effort && info?.efforts?.includes(effort) ? effort : undefined,
    mode,
  };
}
