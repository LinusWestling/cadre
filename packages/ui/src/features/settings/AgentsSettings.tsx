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
import { Checkbox, Toggle } from '../../design/controls.tsx';
import { Avatar, Icon } from '../../design/Icon.tsx';
import { Disclosure } from '../../design/layout.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { AgentPreferences } from '../../domains/agents/AgentChoices.tsx';
import { ConnectButtons, ConnectHint, statusText, useConnect } from '../../domains/agents/AgentConnect.tsx';
import { useAgents, useModelDiscovery } from '../../domains/agents/data.ts';
import { effortName } from '../../domains/agents/effort.ts';
import { HarnessCapabilities } from '../../domains/agents/knowledge/HarnessCapabilities.tsx';
import { modelChoices } from '../../domains/agents/launch.ts';
import { visibleModels } from '../../domains/agents/logic.ts';
import { useHiddenModels } from '../../domains/agents/modelPrefs.ts';
import { useSettings } from '../../domains/settings/data.ts';
import { overlays } from '../../state/overlays.ts';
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
  const { settings, patch } = useSettings();
  const [modelsOpen, setModelsOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const cfg = settings?.backends[id];
  const enabled = cfg?.enabled ?? true;
  const { models, loading, error, retry } = useModelDiscovery(info);
  const { hidden, setVisible } = useHiddenModels(BACKEND_PROVIDER[id], id);
  const name = BACKEND_LABEL[id]?.name ?? HARNESSES[id].name;
  const model = cfg?.defaultModel ?? '';
  const effort = cfg?.defaultEffort ?? '';
  const save = (change: Partial<NonNullable<typeof cfg>>) =>
    patch({ backends: { [id]: { enabled, ...cfg, ...change } } });

  return (
    <div className="card pad stack gap-2" data-testid={`backend-${id}`}>
      <div className="row wrap gap-2">
        <div className="grow">
          <b className="sm">{name}</b>
          <div className="t3 xs">
            {statusText(info)}
            {info?.version ? ` · ${info.version}` : ''}
          </div>
        </div>
        <ConnectButtons info={info} connect={connect} />
        <div className="row gap-1">
          <span className="xs t2">Use backend</span>
          <Toggle
            on={enabled}
            disabled={!settings}
            label={`Use backend ${name}`}
            onChange={(on) => void save({ enabled: on })}
          />
        </div>
      </div>
      <ConnectHint info={info} connect={connect} />
      {info?.login.status === 'signed-out' && info.installed && id === 'claude-acp' && (
        <div className="t3 xs">
          Set ANTHROPIC_API_KEY in the environment {APP_NAME} launches this harness from, then re-check.
        </div>
      )}
      <div className="row wrap gap-2">
        <label className="stack gap-1 xs t2">
          Default model
          <select
            className="in"
            aria-label="Default model"
            value={model}
            disabled={!settings}
            onChange={(e) => {
              void save({ defaultModel: e.currentTarget.value || undefined });
            }}
          >
            {modelChoices(models ? visibleModels(models, hidden) : null, model).map(
              ({ id: value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ),
            )}
          </select>
        </label>
        {((info?.efforts?.length ?? 0) > 0 || effort) && (
          <label className="stack gap-1 xs t2">
            Default effort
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
      </div>
      <Disclosure
        label="Models shown in the composer"
        open={modelsOpen}
        onToggle={() => setModelsOpen(!modelsOpen)}
        meta={
          models ? (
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
        label="Launch options and capabilities"
        open={optionsOpen}
        onToggle={() => setOptionsOpen(!optionsOpen)}
      >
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
        <div className="t3 xs">Save on blur. Clear to use the harness on PATH.</div>
        <HarnessCapabilities backend={id} />
      </Disclosure>
    </div>
  );
}

function ProviderCard({
  provider,
  agents,
  connect,
}: {
  provider: ProviderId;
  agents: AgentBackendInfo[] | undefined;
  connect: ReturnType<typeof useConnect>;
}) {
  const [open, setOpen] = useState(provider === PROVIDER_IDS[0]);
  const spec = PROVIDERS[provider];
  const backends = agents?.filter((a) => a.provider === provider);
  const signedIn = backends?.filter((a) => a.installed && a.login.status === 'signed-in').length;
  return (
    <div className="card" data-testid={`agent-${provider}`}>
      <Disclosure
        label={
          <span className="row gap-2">
            <Avatar provider={provider} />
            <b>{spec.label}</b>
          </span>
        }
        meta={signedIn ? `${signedIn} signed in` : undefined}
        open={open}
        onToggle={() => setOpen(!open)}
      >
        {spec.backends.map((id) => (
          <Harness key={id} id={id} info={backends?.find((a) => a.backend === id)} connect={connect} />
        ))}
      </Disclosure>
    </div>
  );
}

export function AgentsSettings() {
  const { agents, error, recheck } = useAgents();
  const connect = useConnect(recheck);
  const { settings, patch } = useSettings();
  return (
    <>
      <div className="row wrap">
        <span className="xs t3 grow">Sign-in opens the harness’s own login in the terminal.</span>
        <button
          type="button"
          className="btn sm"
          disabled={connect.checking}
          onClick={() => void connect.check()}
        >
          <Icon name="refresh" size="s" /> {connect.checking ? 'Checking…' : 'Check sign-ins again'}
        </button>
      </div>
      {error && <div className="note-k">{error.message}</div>}
      <label className="card pad row wrap">
        <span className="stack grow">
          <b className="sm">Default agent</b>
          <span className="t3 xs">Preselected in a new session. Last used follows your latest pick.</span>
        </span>
        <select
          aria-label="Default agent"
          className="in"
          value={settings?.defaultProvider ?? ''}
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
      <div className="card pad">
        <AgentPreferences />
      </div>
      <label className="card pad row wrap">
        <b className="sm grow">When you send a message while the agent is working</b>
        <select
          className="in"
          value={settings?.whileWorking ?? 'interrupt'}
          disabled={!settings}
          onChange={(e) => void patch({ whileWorking: e.currentTarget.value })}
        >
          <option value="interrupt">Interrupt and send now</option>
          <option value="queue">Wait for the current step</option>
        </select>
      </label>
      {PROVIDER_IDS.map((p) => (
        <ProviderCard key={p} provider={p} agents={agents} connect={connect} />
      ))}
      <div className="card pad row wrap" data-testid="rerun-onboarding">
        <div className="grow">
          <b className="sm">First-run setup</b>
          <div className="t3 xs">Connect an agent or change the project in guided setup.</div>
        </div>
        <button type="button" className="btn sm" onClick={overlays.openOnboarding}>
          Open agent setup
        </button>
      </div>
    </>
  );
}
