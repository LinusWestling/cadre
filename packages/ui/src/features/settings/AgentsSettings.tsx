import {
  type AgentBackendInfo,
  APP_NAME,
  BACKEND_PROVIDER,
  type BackendId,
  HARNESSES,
  PROVIDER_IDS,
  PROVIDERS,
  type ProviderId,
} from '@aieditor/shared';
import { useState } from 'react';
import { attempt } from '../../api/action.ts';
import { useSavedSwitch } from '../../api/savedSwitch.ts';
import { Checkbox, SwitchFailed, Toggle } from '../../design/controls.tsx';
import { Avatar, Icon } from '../../design/Icon.tsx';
import { Disclosure, SettingsGroup } from '../../design/layout.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { ConnectButtons, ConnectHint, useConnect } from '../../domains/agents/AgentConnect.tsx';
import { useAgents, useModelDiscovery } from '../../domains/agents/data.ts';
import { effortName } from '../../domains/agents/effort.ts';
import { HarnessCapabilities } from '../../domains/agents/knowledge/HarnessCapabilities.tsx';
import { modelChoices } from '../../domains/agents/launch.ts';
import { visibleModels } from '../../domains/agents/logic.ts';
import { useHiddenModels } from '../../domains/agents/modelPrefs.ts';
import { useSettings } from '../../domains/settings/data.ts';
import { useApp } from '../../state/app.tsx';
import { overlays } from '../../state/overlays.ts';
import { connectionLabel, providerConnection } from './connections.ts';
import { BACKEND_LABEL } from './modeTable.ts';

function Harness({
  id,
  info,
  connect,
}: {
  id: BackendId;
  info: AgentBackendInfo | undefined;
  connect: ReturnType<typeof useConnect>;
}) {
  const { settings, saveBackend } = useSettings();
  const [modelsOpen, setModelsOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const cfg = settings?.backends[id];
  const enabled = cfg?.enabled ?? true;
  const { models, loading, error, retry } = useModelDiscovery(info);
  const { hidden, setVisible } = useHiddenModels(BACKEND_PROVIDER[id], id);
  const name = BACKEND_LABEL[id]?.name ?? HARNESSES[id].name;
  const model = cfg?.defaultModel ?? '';
  const effort = cfg?.defaultEffort ?? '';
  const { toast } = useApp();
  const save = (change: Partial<NonNullable<typeof cfg>>) => attempt(() => saveBackend(id, change), toast);
  const use = useSavedSwitch(`backend:${id}`, enabled, (on) => saveBackend(id, { enabled: on }));

  return (
    <div className="stack gap-2" data-testid={`backend-${id}`}>
      {info?.error && (
        <div role="status" className="warn-t xs">
          {info.error}
        </div>
      )}
      <div className="row wrap">
        <div className="grow">
          <b>Use this backend</b>
          <div className="t3 xs">Show {name} in the composer.</div>
          <SwitchFailed failed={use.failed} />
        </div>
        <Toggle on={use.on} disabled={!settings} label={`Use backend ${name}`} onChange={use.flip} />
      </div>
      <label className="row wrap">
        <span className="grow">Default model</span>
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
              {label}
            </option>
          ))}
        </select>
      </label>
      {((info?.efforts?.length ?? 0) > 0 || effort) && (
        <label className="row wrap">
          <span className="grow">Default effort</span>
          <select
            className="in"
            aria-label="Default effort"
            value={effort}
            disabled={!settings}
            onChange={(e) => void save({ defaultEffort: e.currentTarget.value || undefined })}
          >
            <option value="">CLI default</option>
            {effort && !info?.efforts?.includes(effort) && <option value={effort}>{effort}</option>}
            {info?.efforts?.map((e) => (
              <option key={e} value={e}>
                {effortName(e)}
              </option>
            ))}
          </select>
        </label>
      )}
      <Disclosure
        label="Models shown in the composer"
        open={modelsOpen}
        onToggle={() => setModelsOpen(!modelsOpen)}
        meta={
          error ? (
            'Discovery failed'
          ) : models ? (
            <>
              <RollingNumber value={visibleModels(models, hidden).length} /> of {models.length}
            </>
          ) : undefined
        }
      >
        {!info?.installed ? (
          <div className="t3 xs">Install this harness to discover its models.</div>
        ) : (
          <>
            {loading || (!models && !error) ? <div className="t3 sm">Discovering models…</div> : null}
            {error && (
              <div role="status" className="warn-t xs">
                {error.message}
              </div>
            )}
            {models?.length === 0 && !loading && !error && (
              <div className="t3 xs">The harness returned no models. Sessions use the CLI default.</div>
            )}
            {models?.map(({ id: value, label, description }) => (
              // biome-ignore lint/a11y/noLabelWithoutControl: Checkbox renders a labelable button.
              <label className="kn-line sm" key={value} title={description ?? value}>
                <Checkbox on={!hidden.has(value)} onChange={(on) => setVisible(value, on)} label={label} />
                {label}
              </label>
            ))}
            {(error || models?.length === 0) && (
              <div>
                <button type="button" className="btn sm" disabled={loading} onClick={() => void retry()}>
                  Retry model discovery
                </button>
              </div>
            )}
          </>
        )}
      </Disclosure>
      <Disclosure
        label="Launch options &amp; capabilities"
        open={optionsOpen}
        onToggle={() => setOptionsOpen(!optionsOpen)}
      >
        {info?.version && (
          <div className="t3 xs">
            {name} · {info.version}
          </div>
        )}
        <label className="stack gap-1 xs t2">
          Launch command
          <input
            className="in mono"
            key={cfg?.command ?? ''}
            disabled={!settings}
            defaultValue={cfg?.command ?? ''}
            placeholder={[HARNESSES[id].launch.command, ...HARNESSES[id].launch.args].join(' ')}
            onBlur={async (e) => {
              const field = e.currentTarget;
              const value = field.value.trim();
              if (value !== (cfg?.command ?? '')) {
                if (await save({ command: value || undefined })) await connect.check();
                else field.value = cfg?.command ?? '';
              }
            }}
          />
        </label>
        <div className="t3 xs">
          Changes save when you leave the field. Clear it to use the command on PATH.
        </div>
        <HarnessCapabilities backend={id} />
      </Disclosure>
    </div>
  );
}

function ProviderRow({
  provider,
  agents,
  connect,
}: {
  provider: ProviderId;
  agents: ReturnType<typeof useAgents>['byBackend'];
  connect: ReturnType<typeof useConnect>;
}) {
  const [open, setOpen] = useState(false);
  const [backend, setBackend] = useState<BackendId>();
  const spec = PROVIDERS[provider];
  const multi = spec.backends.length > 1;
  const { label, setup } = providerConnection(provider, agents, connect.wait?.backend);

  return (
    <div data-testid={`agent-${provider}`}>
      <div className="row wrap gap-1">
        <button type="button" className="it kn-gh grow" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Avatar provider={provider} />
          <span className="stack gap-1 grow">
            <b>{spec.label}</b>
            <span className="t3 xs">{label}</span>
          </span>
          <Icon name={open ? 'cd' : 'cr'} size="s" />
        </button>
        {!multi && setup[0] && (
          <div className="settings-block">
            <ConnectButtons info={setup[0]} connect={connect} compact />
          </div>
        )}
      </div>
      {setup.map(
        (info) =>
          (multi || connect.wait?.backend === info.backend) && (
            <div key={info.backend} className="kn-gb">
              {multi && (
                <div className="row wrap">
                  <span className="sm grow">
                    {HARNESSES[info.backend].name} · {connectionLabel(info)}
                  </span>
                  <ConnectButtons info={info} connect={connect} compact />
                </div>
              )}
              <ConnectHint info={info} connect={connect} />
              {info.backend === 'claude-acp' && info.installed && info.login.status === 'signed-out' && (
                <div className="t3 xs">
                  Set ANTHROPIC_API_KEY in the environment {APP_NAME} launches this backend from, then check
                  again.
                </div>
              )}
            </div>
          ),
      )}
      {open && (
        <div className="kn-gb">
          {spec.backends.map((id) => {
            const info = agents.get(id);
            const controls = <Harness key={id} id={id} info={info} connect={connect} />;
            return multi ? (
              <Disclosure
                key={id}
                label={HARNESSES[id].name}
                meta={connectionLabel(info)}
                open={backend === id}
                onToggle={() => setBackend(backend === id ? undefined : id)}
              >
                {controls}
              </Disclosure>
            ) : (
              controls
            );
          })}
        </div>
      )}
    </div>
  );
}

const followUps = { interrupt: 'Interrupt and send now', queue: 'Wait for the current step' };

function SessionPreferences() {
  const { settings, patch } = useSettings();
  const [open, setOpen] = useState(false);
  const agent = settings?.defaultProvider;
  return (
    <SettingsGroup title="Session preferences">
      <Disclosure
        label={
          <span className="stack gap-1">
            <b>Defaults for new sessions</b>
            {settings && (
              <span className="t3 xs">
                {agent ? PROVIDERS[agent].label : 'Last used agent'} · {followUps[settings.whileWorking]}
              </span>
            )}
          </span>
        }
        open={open}
        onToggle={() => setOpen(!open)}
      >
        <label className="row wrap">
          <span className="stack grow gap-1">
            <b>Default agent</b>
            <span className="t3 xs">Preselected when you start a session.</span>
          </span>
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
        </label>
        <label className="row wrap">
          <span className="stack grow gap-1">
            <b>While an agent is working</b>
            <span className="t3 xs">When you send a follow-up message.</span>
          </span>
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
        </label>
      </Disclosure>
    </SettingsGroup>
  );
}

export function AgentsSettings() {
  const { byBackend, error, recheck } = useAgents();
  const connect = useConnect(recheck);
  return (
    <>
      <SettingsGroup title="Connections">
        <div className="settings-row">
          <div className="grow">
            <b>Available providers</b>
            <div className="t3 xs">Sign-in opens the provider’s terminal.</div>
          </div>
          <button
            type="button"
            className="btn sm"
            disabled={connect.checking}
            onClick={() => void connect.check()}
            data-testid="connect-recheck"
          >
            <Icon name="refresh" size="s" /> {connect.checking ? 'Checking…' : 'Check again'}
          </button>
        </div>
        {error && (
          <div role="alert" className="settings-block warn-t sm">
            {error.message}
          </div>
        )}
        {PROVIDER_IDS.map((p) => (
          <ProviderRow key={p} provider={p} agents={byBackend} connect={connect} />
        ))}
        <div className="settings-row" data-testid="rerun-onboarding">
          <div className="grow">
            <b>Guided setup</b>
            <div className="t3 xs">Connect an agent or change projects.</div>
          </div>
          <button type="button" className="btn sm" onClick={overlays.openOnboarding}>
            Open setup
          </button>
        </div>
      </SettingsGroup>
      <SessionPreferences />
      <div className="row wrap sm t2">
        Looking for {APP_NAME} prompts?
        <button type="button" className="btn ghost sm" onClick={overlays.openPrompts}>
          Skills &amp; guidance →
        </button>
      </div>
    </>
  );
}
