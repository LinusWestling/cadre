import { type AgentBackendInfo, type BackendId, PROVIDERS, type ProviderId } from '@aieditor/shared';
import { type ReactNode, useState } from 'react';
import { Avatar } from '../../design/Icon.tsx';
import { Disclosure, SettingsRow } from '../../design/layout.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { ConnectButtons, ConnectHint, type useConnect } from '../../domains/agents/AgentConnect.tsx';
import { ApiKeyForm } from '../../domains/agents/ApiKeyForm.tsx';
import { apiKeyRemoval, useSetApiKey } from '../../domains/agents/data.ts';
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
  options: (id: BackendId, variant: (typeof KIND)[keyof typeof KIND] | undefined) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { label, backends } = PROVIDERS[provider];
  const ways = connectionWays(provider, agents);
  const wait = connect.wait && backends.includes(connect.wait.backend) ? connect.wait : null;
  const status =
    wait && !wait.error ? (wait.kind === 'install' ? 'Installing…' : 'Signing in…') : connectionLabel(ways);
  // A command that runs, or failed, stays in sight.
  const expanded = open || !!wait;
  return (
    <div className="agent-conn" data-testid={`agent-${provider}`}>
      <Disclosure
        label={
          <span className="row gap-2">
            <Avatar provider={provider} />
            {label}
          </span>
        }
        meta={status}
        warn={!!wait?.error || !!wait?.stalled || ways.some((way) => way.refused)}
        open={expanded}
        onToggle={() => setOpen(!expanded)}
      >
        {ways.map((way) => (
          <WayRow
            key={way.kind}
            way={way}
            connect={connect}
            ownsConnection={way.kind === 'account' || way.backend !== ways[0].backend}
          />
        ))}
        {backends.map((id) => {
          const variant =
            backends.length > 1 ? KIND[id === ways[0].backend ? 'account' : 'api-key'] : undefined;
          return (
            <div key={id} className="agent-settings">
              {variant && <h4 className="settings-block m0 sm">{variant} settings</h4>}
              {options(id, variant)}
            </div>
          );
        })}
      </Disclosure>
    </div>
  );
}

function WayRow({
  way,
  connect,
  ownsConnection,
}: {
  way: Way;
  connect: ReturnType<typeof useConnect>;
  /** Its CLI is installed and signed in from this line, not from the one above. */
  ownsConnection: boolean;
}) {
  const { api } = useApp();
  const [adding, setAdding] = useState(false);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [setKey, busy] = useSetApiKey();
  const { backend, info, action, removable } = way;
  const removal = backend && apiKeyRemoval(backend);
  const desktop = api.role === 'desktop';
  // A command keeps its Stop and its hint until it ends, also when a check already found what it installed.
  const running = ownsConnection && !!backend && connect.wait?.backend === backend;
  return (
    <>
      <SettingsRow
        label={KIND[way.kind]}
        hint={<span className={way.refused ? 'warn-t' : undefined}>{way.text}</span>}
        testId={`way-${way.kind}`}
      >
        {(action === 'connect' || running) && <ConnectButtons info={info} connect={connect} />}
        {action === 'add-key' && desktop && !adding && (
          <button
            type="button"
            className="btn sm"
            onClick={() => setAdding(true)}
            aria-label="Add API key"
            data-testid="add-key"
          >
            Add key
          </button>
        )}
        {removable && desktop && backend && removal && (
          <button
            type="button"
            className="btn sm"
            disabled={busy}
            aria-busy={busy}
            onClick={() => {
              if (removal.confirmation) setConfirmRemoval(true);
              else void setKey(backend, null);
            }}
            data-testid="remove-key"
          >
            {removal.label}
          </button>
        )}
      </SettingsRow>
      {confirmRemoval && backend && removal?.confirmation && (
        <ConfirmModal
          title="Remove API key?"
          body={removal.confirmation}
          confirmLabel={removal.label}
          danger
          busy={busy}
          onCancel={() => setConfirmRemoval(false)}
          onConfirm={async () => {
            if (await setKey(backend, null)) setConfirmRemoval(false);
          }}
        />
      )}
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
