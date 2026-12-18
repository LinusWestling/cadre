import { type AgentBackendInfo, APP_NAME, type BackendId, PROVIDERS, type Settings } from '@aieditor/shared';
import { Avatar } from '../../design/Icon.tsx';
import { Disclosure } from '../../design/layout.tsx';
import { StatusNote } from '../../design/StatusNote.tsx';
import { statusText } from '../../domains/agents/connectLogic.ts';
import { ACCOUNT_NOTE, ACCOUNT_OPTIONS, setupReady } from '../../domains/onboarding/logic.ts';
import { desktop } from '../../state/desktop.ts';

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
  onCopy,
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
  onCopy: (command: string) => void;
}) {
  const apiKey =
    selected === 'claude-acp'
      ? 'ANTHROPIC_API_KEY'
      : selected === 'gemini-cli-acp'
        ? 'GEMINI_API_KEY'
        : undefined;
  const windows = desktop?.platform === 'win32';
  const example = windows ? `$env:${apiKey} = "your-api-key"` : `export ${apiKey}="your-api-key"`;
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
      {apiKey && !ready && (
        <StatusNote title={`Set ${apiKey} in ${APP_NAME}’s launch environment`}>
          {windows
            ? `Set the key in PowerShell, fully quit ${APP_NAME}, then start the ${APP_NAME} executable from that same shell.`
            : `Export the key in an external terminal, fully quit ${APP_NAME}, and launch the app from that same terminal.`}
          {(desktop?.platform === 'darwin' || !desktop) && (
            <p>
              On macOS, run the {APP_NAME} executable inside <code>{APP_NAME}.app/Contents/MacOS</code> from
              that terminal. Opening {APP_NAME} from the Dock does not inherit the key you exported.
            </p>
          )}
          <div className="row gap-2 wrap mt-2">
            <button type="button" className="btn sm" onClick={() => onCopy(example)}>
              Copy example
            </button>
            {selected === 'claude-acp' && (
              <button type="button" className="btn sm ghost" onClick={() => onChoose('claude-native')}>
                Use subscription sign-in
              </button>
            )}
          </div>
        </StatusNote>
      )}
    </>
  );
}
