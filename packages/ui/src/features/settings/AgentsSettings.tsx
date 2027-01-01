import {
  type AgentBackendInfo,
  BACKEND_PROVIDER,
  type BackendId,
  HARNESSES,
  PROVIDER_IDS,
  PROVIDERS,
  type WhileWorking,
} from '@aieditor/shared';
import { useState } from 'react';
import { attempt } from '../../api/action.ts';
import { useSavedSwitch } from '../../api/savedSwitch.ts';
import { Checkbox, SwitchFailed, Toggle } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Disclosure, Empty, SettingsGroup, SettingsRow } from '../../design/layout.tsx';
import { useConnect } from '../../domains/agents/AgentConnect.tsx';
import { useAgents, useModelDiscovery } from '../../domains/agents/data.ts';
import { effortName } from '../../domains/agents/effort.ts';
import { HarnessCapabilities } from '../../domains/agents/knowledge/HarnessCapabilities.tsx';
import { modelChoices } from '../../domains/agents/launch.ts';
import { visibleModels } from '../../domains/agents/logic.ts';
import { useHiddenModels } from '../../domains/agents/modelPrefs.ts';
import { useSettings } from '../../domains/settings/data.ts';
import { useApp } from '../../state/app.tsx';
import { overlays } from '../../state/overlays.ts';
import { Connection } from './Connection.tsx';
import { SettingsReadStatus } from './SettingsReadStatus.tsx';

function Harness({
  id,
  info,
  connect,
  variant,
}: {
  id: BackendId;
  info: AgentBackendInfo | undefined;
  connect: ReturnType<typeof useConnect>;
  variant?: string;
}) {
  const { settings, saveBackend } = useSettings();
  const [optionsOpen, setOptionsOpen] = useState(false);
  const cfg = settings?.backends[id];
  const enabled = cfg?.enabled ?? true;
  const { models, loading, error, retry } = useModelDiscovery(info);
  const { hidden, setVisible } = useHiddenModels(BACKEND_PROVIDER[id], id, cfg?.defaultModel);
  const name = PROVIDERS[BACKEND_PROVIDER[id]].label;
  const model = cfg?.defaultModel ?? '';
  const effort = cfg?.defaultEffort ?? '';
  const { toast } = useApp();
  const save = (change: Partial<NonNullable<typeof cfg>>) => attempt(() => saveBackend(id, change), toast);
  const use = useSavedSwitch(`backend:${id}`, enabled, (on) => saveBackend(id, { enabled: on }));

  return (
    <div data-testid={`backend-${id}`}>
      {info?.error && (
        <div role="status" className="settings-block warn-t xs">
          {info.error}
        </div>
      )}
      <SettingsRow label="Enabled" hint={use.failed && <SwitchFailed failed={use.failed} />}>
        <Toggle
          on={use.on}
          disabled={!settings}
          label={variant ? `Enable ${name} with ${variant.toLowerCase()}` : `Enable ${name}`}
          onChange={use.flip}
        />
      </SettingsRow>
      <SettingsRow label="Default model" control>
        <select
          className="in"
          aria-label="Default model"
          value={model}
          disabled={!settings}
          onChange={(e) => {
            void save({ defaultModel: e.currentTarget.value || undefined });
          }}
        >
          {modelChoices(models ? visibleModels(models, hidden) : null, model).map(({ id: value, label }) => (
            <option key={value} value={value}>
              {value ? label : 'Default'}
            </option>
          ))}
        </select>
      </SettingsRow>
      {((info?.efforts?.length ?? 0) > 0 || effort) && (
        <SettingsRow label="Default effort" control>
          <select
            className="in"
            aria-label="Default effort"
            value={effort}
            disabled={!settings}
            onChange={(e) => void save({ defaultEffort: e.currentTarget.value || undefined })}
          >
            <option value="">Default</option>
            {effort && !info?.efforts?.includes(effort) && <option value={effort}>{effort}</option>}
            {info?.efforts?.map((e) => (
              <option key={e} value={e}>
                {effortName(e)}
              </option>
            ))}
          </select>
        </SettingsRow>
      )}
      <SettingsRow label="Models shown in the composer">
        {!info?.installed ? (
          <Empty>{info ? 'Agent not installed' : 'Agent not checked'}</Empty>
        ) : (
          <div className="agent-models row wrap gap-2">
            {loading || (!models && !error) ? <Empty>Discovering models…</Empty> : null}
            {error && (
              <span role="alert" className="warn-t xs">
                {error.message}
              </span>
            )}
            {models?.length === 0 && !loading && !error && <Empty>No models found</Empty>}
            {models?.map(({ id: value, label, description }) => (
              // biome-ignore lint/a11y/noLabelWithoutControl: Checkbox renders a labelable button.
              <label className="row gap-1" key={value} title={description ?? value}>
                <Checkbox
                  on={!hidden.has(value)}
                  disabled={value === model}
                  onChange={(on) => setVisible(value, on)}
                  label={label}
                />
                {label}
              </label>
            ))}
            {(error || models?.length === 0) && (
              <button
                type="button"
                className="btn sm"
                aria-label="Retry model discovery"
                disabled={loading}
                onClick={() => void retry()}
              >
                Retry
              </button>
            )}
          </div>
        )}
      </SettingsRow>
      <Disclosure
        label="Advanced"
        meta={info?.version}
        open={optionsOpen}
        onToggle={() => setOptionsOpen(!optionsOpen)}
      >
        <SettingsRow label="Launch command" control>
          <input
            className="agent-command in mono"
            key={cfg?.command ?? ''}
            disabled={!settings}
            defaultValue={cfg?.command ?? ''}
            placeholder={[HARNESSES[id].launch.command, ...HARNESSES[id].launch.args].join(' ')}
            onBlur={async (e) => {
              const field = e.currentTarget;
              const value = field.value.trim();
              if (value !== (cfg?.command ?? '')) {
                const result = await save({ command: value || undefined });
                if (result.ok) await connect.check();
                else if (field.value.trim() === value) field.value = cfg?.command ?? '';
              }
            }}
          />
        </SettingsRow>
        <HarnessCapabilities backend={id} />
      </Disclosure>
    </div>
  );
}

const followUps = {
  interrupt: 'Interrupt and send',
  queue: 'Wait for the current step',
} satisfies Record<WhileWorking, string>;

function SessionPreferences() {
  const { settings, patch } = useSettings();
  const agent = settings?.defaultProvider;
  return (
    <SettingsGroup title="Session preferences">
      <SettingsRow label="Default agent" control>
        <select
          aria-label="Default agent"
          className="in"
          value={agent ?? ''}
          disabled={!settings}
          onChange={(e) => void patch({ defaultProvider: e.currentTarget.value || null })}
        >
          <option value="">Last used</option>
          {PROVIDER_IDS.map((p) => (
            <option key={p} value={p}>
              {PROVIDERS[p].label}
            </option>
          ))}
        </select>
      </SettingsRow>
      <SettingsRow label="Follow-up messages" control>
        <select
          className="in"
          value={settings?.whileWorking ?? 'interrupt'}
          disabled={!settings}
          onChange={(e) => void patch({ whileWorking: e.currentTarget.value })}
        >
          {Object.entries(followUps).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </SettingsRow>
    </SettingsGroup>
  );
}

export function AgentsSettings() {
  const { settings, error: settingsError, reload: reloadSettings } = useSettings();
  const { byBackend, error, recheck } = useAgents();
  const connect = useConnect(recheck);
  if (!settings) return <SettingsReadStatus error={settingsError} reload={reloadSettings} />;
  return (
    <>
      <SettingsGroup
        title="Connections"
        action={
          <button
            type="button"
            className="btn sm ghost"
            disabled={connect.checking}
            aria-busy={connect.checking}
            onClick={() => void connect.check()}
            data-testid="connect-recheck"
          >
            <Icon name="refresh" size="s" /> {connect.checking ? 'Checking…' : 'Check again'}
          </button>
        }
      >
        {error && (
          <div role="alert" className="settings-block warn-t sm">
            {error.message}
          </div>
        )}
        {PROVIDER_IDS.map((p) => (
          <Connection
            key={p}
            provider={p}
            agents={byBackend}
            connect={connect}
            options={(id, variant) => (
              <Harness id={id} info={byBackend.get(id)} connect={connect} variant={variant} />
            )}
          />
        ))}
      </SettingsGroup>
      <SessionPreferences />
      <div className="row">
        <span className="grow" />
        <button
          type="button"
          className="btn ghost sm"
          onClick={overlays.openOnboarding}
          data-testid="rerun-onboarding"
        >
          Open setup
        </button>
      </div>
    </>
  );
}
