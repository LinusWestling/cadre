import { type AgentBackendInfo, type BackendId, PROVIDERS, type Settings } from '@aieditor/shared';
import { Avatar } from '../../design/Icon.tsx';
import { Disclosure } from '../../design/layout.tsx';
import { ApiKeyForm } from '../../domains/agents/ApiKeyForm.tsx';
import { statusText } from '../../domains/agents/connectLogic.ts';
import { ACCOUNT_NOTE, ACCOUNT_OPTIONS, setupReady } from '../../domains/onboarding/logic.ts';

export function SetupAccounts({
  account,
  selected,
  agents,
  settings,
  ready,
  other,
  onChoose,
  onToggle,
  onPick,
}: {
  account: BackendId | '';
  selected: BackendId | undefined;
  agents: AgentBackendInfo[];
  settings: Settings | undefined;
  ready: boolean;
  other: boolean;
  onChoose: (id: BackendId | '') => void;
  onToggle: () => void;
  onPick: (id: BackendId) => void;
}) {
  const info = agents.find((agent) => agent.backend === selected);
  const keyOnly = selected === 'claude-acp' || selected === 'gemini-cli-acp';
  return (
    <>
      <p className="sm t3">{ACCOUNT_NOTE}</p>
      {!ready && (
        <label className="row wrap gap-2 sm">
          Account you want to use
          <select
            className="btn"
            value={account}
            onChange={(e) => onChoose(ACCOUNT_OPTIONS.find((x) => x.id === e.target.value)?.id ?? '')}
          >
            <option value="">Recommend an agent</option>
            {ACCOUNT_OPTIONS.map((option) => (
              <option
                value={option.id}
                key={option.id}
                disabled={settings?.backends[option.id]?.enabled === false}
              >
                {option.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <Disclosure label="Choose another agent" open={other} onToggle={onToggle}>
        <div className="stack gap-1 mt-2">
          {[...agents]
            .sort((a, b) => Number(setupReady(b)) - Number(setupReady(a)))
            .map((agent) => (
              <button
                key={agent.backend}
                type="button"
                className="it row gap-2"
                aria-pressed={selected === agent.backend}
                onClick={() => onPick(agent.backend)}
              >
                <Avatar provider={agent.provider} size="s" />
                <span>
                  {PROVIDERS[agent.provider].label} ·{' '}
                  {ACCOUNT_OPTIONS.find((x) => x.id === agent.backend)?.label}
                </span>
                <span className="t3 xs">{statusText(agent)}</span>
              </button>
            ))}
        </div>
      </Disclosure>
      {!ready && selected === 'claude-native' && (
        <div>
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => onChoose('claude-acp')}
            disabled={settings?.backends['claude-acp']?.enabled === false}
          >
            Use an Anthropic API key
          </button>
        </div>
      )}
      {!ready && keyOnly && info?.installed && <ApiKeyForm key={selected} backend={selected} />}
      {!ready && selected === 'claude-acp' && (
        <div>
          <button type="button" className="btn sm ghost" onClick={() => onChoose('claude-native')}>
            Use subscription sign-in
          </button>
        </div>
      )}
    </>
  );
}
