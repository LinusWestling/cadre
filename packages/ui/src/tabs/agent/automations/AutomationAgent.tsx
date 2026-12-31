import type { AgentBackendInfo, BackendId, ProviderId } from '@aieditor/shared';
import { useState } from 'react';
import { AgentPicker } from '../../../domains/agents/ModelPicker.tsx';
import { lastPickFor, newChatPreset } from '../../../domains/agents/picks.ts';
import { readyForProvider, setupReady } from '../../../domains/onboarding/logic.ts';
import { AutomationMode } from './AutomationMode.tsx';
import { type Draft, supportedMode } from './model.ts';

/** Agent, model, effort and approval mode of every run. */
export function AutomationAgent({
  agents,
  draft,
  onChange,
}: {
  agents: AgentBackendInfo[] | null;
  draft: Draft;
  onChange: (patch: Partial<Draft>) => void;
}) {
  const available = agents?.filter(setupReady) ?? null;
  const [backends, setBackends] = useState<Partial<Record<ProviderId, BackendId>>>({});
  const infoFor = (p: ProviderId) =>
    readyForProvider(
      available ?? [],
      p,
      backends[p] ?? (p === draft.provider ? draft.backend : undefined) ?? lastPickFor(p).backend,
    );
  const info = infoFor(draft.provider);
  return (
    <>
      <AgentPicker
        agents={available}
        provider={draft.provider}
        model={draft.model}
        infoFor={infoFor}
        onBackend={(p, backend) => {
          if (backend === infoFor(p)?.backend) {
            if (p === draft.provider && draft.backend !== backend) onChange({ backend });
            return;
          }
          setBackends((current) => ({ ...current, [p]: backend }));
          if (p !== draft.provider) return;
          const next = available?.find((a) => a.backend === backend);
          onChange({
            backend,
            model: undefined,
            effort: undefined,
            mode: supportedMode(draft.mode, next),
          });
        }}
        onPick={(p, model) =>
          onChange({ ...newChatPreset(p, model, infoFor(p)), mode: supportedMode(draft.mode, infoFor(p)) })
        }
        effort={{
          value: draft.effort,
          onChange: (effort) => onChange({ effort, backend: info?.backend }),
        }}
      />
      <AutomationMode
        name={draft.name}
        provider={draft.provider}
        info={info}
        mode={draft.mode}
        onChange={(mode) => onChange({ mode })}
      />
    </>
  );
}
