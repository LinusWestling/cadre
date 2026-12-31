import { type AgentBackendInfo, type BackendId, PROVIDERS, type ProviderId } from '@aieditor/shared';
import { type ReactNode, useState } from 'react';
import { Avatar, Icon } from '../../design/Icon.tsx';
import { Disclosure } from '../../design/layout.tsx';
import { ConnectButtons, ConnectHint, type useConnect } from '../../domains/agents/AgentConnect.tsx';
import { ApiKeyForm } from '../../domains/agents/ApiKeyForm.tsx';
import { useSetApiKey } from '../../domains/agents/data.ts';
import { useApp } from '../../state/app.tsx';
import { connectionLabel, connectionWays, type Way } from './connections.ts';
import './connection.css';

const KIND = { account: 'Account', 'api-key': 'API key' } as const;

/** One provider: logo, name and what it runs on. Inside, its two ways to connect and its options. */
export function Connection({
  provider,
  agents,
  connect,
  options,
}: {
  provider: ProviderId;
  agents: ReadonlyMap<BackendId, AgentBackendInfo>;
  connect: ReturnType<typeof useConnect>;
  options: (id: BackendId) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<BackendId>();
  const { label, backends } = PROVIDERS[provider];
  const ways = connectionWays(provider, agents);
  const wait = connect.wait && backends.includes(connect.wait.backend) ? connect.wait : null;
  const status =
    wait && !wait.error ? (wait.kind === 'install' ? 'Installing…' : 'Signing in…') : connectionLabel(ways);
  const connected = ways.some((way) => way.active);
  // A command that runs, or failed, stays in sight.
  const expanded = open || !!wait;
  return (
    <div className="agent-conn" data-testid={`agent-${provider}`}>
      <button
        type="button"
        className="it agent-conn-hd"
        aria-expanded={expanded}
        onClick={() => setOpen(!expanded)}
      >
        <Avatar provider={provider} />
        <b className="grow">{label}</b>
        <span className={connected ? 't2' : 't3'}>{status}</span>
        <Icon name={expanded ? 'cd' : 'cr'} size="s" />
      </button>
      {expanded && (
        <div className="agent-conn-bd">
          {ways.map((way) => (
            <WayRow
              key={way.kind}
              way={way}
              connect={connect}
              ownCli={way.kind === 'account' || way.backend !== ways[0].backend}
            />
          ))}
          {backends.map((id) => (
            <Disclosure
              key={id}
              label={
                backends.length > 1
                  ? `${KIND[id === ways[0].backend ? 'account' : 'api-key']} options`
                  : 'Options'
              }
              open={shown === id}
              onToggle={() => setShown(shown === id ? undefined : id)}
            >
              {options(id)}
            </Disclosure>
          ))}
        </div>
      )}
    </div>
  );
}

function WayRow({
  way,
  connect,
  ownCli,
}: {
  way: Way;
  connect: ReturnType<typeof useConnect>;
  /** Its CLI is installed and signed in from this line, not from the one above. */
  ownCli: boolean;
}) {
  const { api } = useApp();
  const [adding, setAdding] = useState(false);
  const [setKey, busy] = useSetApiKey();
  const { backend, info, action, removable } = way;
  const desktop = api.role === 'desktop';
  // A command keeps its Stop and its hint until it ends, also when a check already found what it installed.
  const running = ownCli && !!backend && connect.wait?.backend === backend;
  return (
    <>
      <div className="agent-conn-way" data-testid={`way-${way.kind}`}>
        <span className="t2">{KIND[way.kind]}</span>
        <span className={`grow${way.active ? '' : ' t3'}`}>{way.text}</span>
        {(action === 'connect' || running) && <ConnectButtons info={info} connect={connect} compact quiet />}
        {action === 'add-key' && desktop && !adding && (
          <button type="button" className="btn sm" onClick={() => setAdding(true)} data-testid="add-key">
            Add key
          </button>
        )}
        {removable && desktop && backend && (
          <button
            type="button"
            className="btn sm"
            disabled={busy}
            aria-busy={busy}
            onClick={() => void setKey(backend, null)}
            data-testid="remove-key"
          >
            {busy ? 'Removing…' : 'Remove'}
          </button>
        )}
      </div>
      {adding && action === 'add-key' && backend && (
        <ApiKeyForm
          backend={backend}
          signedIn={info?.login.status === 'signed-in'}
          onClose={() => setAdding(false)}
        />
      )}
      {running && <ConnectHint info={info} connect={connect} />}
    </>
  );
}
