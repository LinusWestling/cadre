import { useMemo } from 'react';
import { useAgentList } from '../agents/data.ts';
import { clampEffort } from '../agents/effort.ts';
import { useHiddenModels } from '../agents/modelPrefs.ts';
import { draftBackend, draftDefaults, draftProvider, lastPickFor } from '../agents/picks.ts';
import { providerStatus } from '../agents/providerStatus.ts';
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
  const status = providerStatus(provider, agents);
  const last = useMemo(() => lastPickFor(provider), [provider]);
  const info = draftBackend(provider, agents, last.backend);
  const { hidden } = useHiddenModels(provider, info?.backend);
  const defaults = draftDefaults(last, info, settings, hidden);
  const effort = clampEffort(defaults.effort, info?.efforts, info?.defaultEffort);
  const mode = resolveDraftMode(null, last.mode, useDefaultMode(info?.backend), info?.modes);
  return {
    /** The installed agents are still being looked up. */
    loading: agents === null,
    provider,
    /** Undefined while the agents load, or when none is installed. */
    info,
    /** `ok` is false until the agent can start a session (not installed, signed out, still checking). */
    status,
    model: defaults.model,
    /** Only a level this backend takes. */
    effort: effort && info?.efforts?.includes(effort) ? effort : undefined,
    mode,
  };
}
