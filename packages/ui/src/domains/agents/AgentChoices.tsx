import { type AgentBackendInfo, PROVIDER_IDS, PROVIDERS, type ProviderId } from '@aieditor/shared';
import { useLayoutEffect, useRef, useState } from 'react';
import { Segmented, Toggle } from '../../design/controls.tsx';
import { useNow } from '../../design/hooks/useNow.ts';
import { usePref } from '../../design/hooks/usePref.ts';
import { Icon } from '../../design/Icon.tsx';
import { ProviderDot } from '../../design/ProviderDot.tsx';
import { useUsage } from '../usage/data.ts';
import { backendReady } from './providerStatus.ts';
import { type AgentRole, agentChoices, parsePreferences, ROLES } from './suggestions.ts';
import './AgentChoices.css';

const RESERVES = Array.from({ length: 21 }, (_, i) => i * 5);

function useSuggestions() {
  return usePref('agent.suggestions', true, (s) => s !== 'false');
}

function usePreferences() {
  const [raw, save] = usePref('agent.preferences', '{}');
  return { prefs: parsePreferences(raw), save };
}

export function AgentPreferences() {
  const [enabled, setEnabled] = useSuggestions();
  const { prefs, save } = usePreferences();
  return (
    <div className="stack gap-2 ag-preferences">
      <div className="row">
        <b className="sm grow">Suggest an agent</b>
        <Toggle label="Suggest an agent" on={enabled} onChange={setEnabled} />
      </div>
      <span className="xs t2">
        Saved on this device. Suggestions never change your selection. Agents below reserve stay available to
        choose.
      </span>
      <div className="row wrap gap-2">
        {ROLES.map((role) => (
          <label key={role} className="stack gap-1 xs t2 grow">
            {role}
            <select
              className="in"
              aria-label={`Preferred agent for ${role.toLowerCase()}`}
              value={prefs.preferred[role] ?? ''}
              onChange={(e) =>
                save(
                  JSON.stringify({
                    ...prefs,
                    preferred: { ...prefs.preferred, [role]: e.currentTarget.value || undefined },
                  }),
                )
              }
            >
              <option value="">No preference</option>
              {PROVIDER_IDS.map((p) => (
                <option key={p} value={p}>
                  {PROVIDERS[p].label}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <b className="sm">Usage to keep in reserve</b>
      <div className="row wrap gap-2">
        {PROVIDER_IDS.map((p) => (
          <label key={p} className="stack gap-1 xs t2 grow">
            {PROVIDERS[p].label}
            <select
              className="in"
              aria-label={`${PROVIDERS[p].label} reserve`}
              value={prefs.reserves[p] ?? 0}
              onChange={(e) =>
                save(
                  JSON.stringify({
                    ...prefs,
                    reserves: { ...prefs.reserves, [p]: Number(e.currentTarget.value) },
                  }),
                )
              }
            >
              {RESERVES.map((pct) => (
                <option key={pct} value={pct}>
                  {pct}%
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
    </div>
  );
}

/** In a draft the Models view also lists uninstalled agents with installation help. */
export function AgentChoices({
  providers = PROVIDER_IDS,
  agents,
  infoFor,
  selected,
  onChoose,
  role: [role, setRole],
  draft = false,
  focusOnOpen = false,
}: {
  providers?: readonly ProviderId[];
  agents: AgentBackendInfo[] | null;
  infoFor: (p: ProviderId) => AgentBackendInfo | undefined;
  selected: ProviderId;
  onChoose: (provider: ProviderId) => void;
  role: [AgentRole, (role: AgentRole) => void];
  draft?: boolean;
  focusOnOpen?: boolean;
}) {
  const [enabled, setEnabled] = useSuggestions();
  const [editing, setEditing] = useState(false);
  const selectedRow = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (focusOnOpen) selectedRow.current?.focus();
  }, [focusOnOpen]);
  const { prefs } = usePreferences();
  const { usage } = useUsage();
  const now = useNow(30_000, enabled);
  const rows = agentChoices(providers, infoFor, usage, role, prefs, now);
  return (
    <div className="ag-choices stack gap-1">
      <div className="row wrap gap-1">
        <button
          type="button"
          className="btn ghost sm"
          aria-expanded={editing}
          onClick={() => setEditing(!editing)}
        >
          {editing ? 'Back to agents' : 'Agent preferences'}
        </button>
        {!editing && (
          <button type="button" className="btn ghost sm" onClick={() => setEnabled(!enabled)}>
            {enabled ? 'Hide suggestions' : 'Show suggestions'}
          </button>
        )}
      </div>
      {!editing && enabled && (
        <Segmented
          ariaLabel="Agent role"
          value={role}
          options={ROLES.map((value) => ({ value, label: value }))}
          onChange={setRole}
        />
      )}
      {!editing &&
        rows.map(({ provider, reason, below, left, preferred, suggested }) => {
          const on = provider === selected;
          const label = PROVIDERS[provider].label;
          if (draft && !on && !preferred && !agents?.some((a) => a.provider === provider && a.installed))
            return null;
          const disabled = draft && !backendReady(infoFor(provider)).ok;
          return (
            <button
              key={provider}
              ref={on ? selectedRow : undefined}
              type="button"
              className="ag-choice row"
              data-nav={disabled ? undefined : true}
              aria-pressed={on}
              disabled={disabled}
              onClick={() => onChoose(provider)}
              data-testid={`choose-agent-${provider}`}
            >
              <ProviderDot provider={provider} />
              <span className="grow">
                <span className="sm b">
                  {label}
                  {enabled && suggested && <span className="ag-suggested"> · Suggested</span>}
                </span>
                {enabled && <span className="ag-reason xs t2">{agents ? reason : 'Checking…'}</span>}
              </span>
              {on ? (
                <Icon name="check" size="s" />
              ) : (
                !disabled &&
                enabled && (
                  <span className="xs t2">
                    {below || left === 0 ? 'Choose anyway' : suggested ? `Use ${label}` : 'Choose'}
                  </span>
                )
              )}
            </button>
          );
        })}
      {editing && <AgentPreferences />}
    </div>
  );
}
