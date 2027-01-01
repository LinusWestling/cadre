import type { Connector } from '@aieditor/shared';
import { useId, useLayoutEffect, useState } from 'react';
import { latest } from '../../api/latest.ts';
import { Modal } from '../../design/Modal.tsx';
import type { Origin } from '../../design/motion.ts';
import './connectors.css';
import { ConnectorForm } from './ConnectorForm.tsx';
import {
  type CatalogEntry,
  catalogDraft,
  catalogEditDraft,
  connectorCatalog,
  endpointEntry,
  entryOf,
} from './catalog.ts';
import { useConnectorChecks, useConnectors, useStartConnectorSetup } from './data.ts';
import { canSaveConnector } from './health.ts';
import { IntegrationMark } from './IntegrationMark.tsx';
import { type ConnectorDraft, EMPTY_DRAFT } from './logic.ts';
import { SetupFailure, SetupFooter, SetupInChat } from './SetupParts.tsx';
import { useTestedSave } from './useTestedSave.ts';

/** Which dialog a name leads to. Decided once, when it opens: a save changes the list underneath it. */
export function setupFor(name: string | undefined, connectors: readonly Connector[]) {
  const connector = connectors.find((c) => c.name === name);
  const entry = connector ? entryOf(connector) : connectorCatalog.find((e) => e.id === name);
  // A known service only needs its key. Everything else about it stays as it was saved.
  const keys = connector ? catalogEditDraft(connector).secrets : [];
  const [key] = keys;
  const [expected] = endpointEntry(connector?.url)?.setup?.secrets ?? [];
  const keyOnly =
    connector?.keyRejected &&
    key &&
    expected &&
    keys.length === 1 &&
    key.key.toLowerCase() === expected.key.toLowerCase();
  return connector && !keyOnly
    ? ({ kind: 'form', connector } as const)
    : entry
      ? ({ kind: 'service', entry, connector } as const)
      : ({ kind: 'form', connector } as const);
}

/**
 * Connect a service, enter a new key, or add or change a server. `name` is a connected server or a service in
 * the catalog; without one it is a new server. `onDone` gets the saved name.
 */
export function IntegrationSetup({
  name,
  origin = null,
  onDone,
  onRemove,
  onClose,
}: {
  name?: string | undefined;
  origin?: Origin | null;
  onDone: (name: string, enabled: boolean) => void;
  onRemove?: (connector: Connector) => void;
  onClose: () => void;
}) {
  const { connectors = [], save } = useConnectors();
  const { testDraft, record } = useConnectorChecks();
  const startInChat = useStartConnectorSetup();
  const [target] = useState(() => setupFor(name, connectors));
  const { connector } = target;
  const [completion] = useState(latest);
  useLayoutEffect(() => completion.cancel, [completion]);
  const onTest = (d: ConnectorDraft) => testDraft(d, connector);
  const onSave: Parameters<typeof useTestedSave>[1] = async (d, check) => {
    const current = completion.begin();
    if (!(await save(d, connector))) return false;
    if (check) record(d.name.trim(), check);
    if (current()) onDone(d.name.trim(), d.enabled);
    return true;
  };
  if (target.kind === 'service')
    return (
      <ServiceSetup
        entry={target.entry}
        draft={connector ? catalogEditDraft(connector) : catalogDraft(target.entry)}
        renew={!!connector}
        origin={origin}
        onTest={onTest}
        onSave={onSave}
        onChat={() => {
          onClose();
          startInChat(target.entry.name);
        }}
        onRemove={connector && onRemove ? () => onRemove(connector) : undefined}
        onClose={onClose}
      />
    );
  return (
    <ConnectorForm
      title={connector ? connector.name : name ? `Connect ${name}` : 'Add integration'}
      draft={connector ? catalogEditDraft(connector) : { ...EMPTY_DRAFT, name: name ?? '' }}
      saveLabel={connector ? 'Save' : 'Connect'}
      origin={origin}
      taken={connectors.filter((c) => c.name !== connector?.name).map((c) => c.name)}
      lead={(disabled) =>
        connector ? (
          onRemove && (
            <button
              type="button"
              className="btn ghost danger"
              disabled={disabled}
              onClick={() => onRemove(connector)}
            >
              Remove
            </button>
          )
        ) : (
          <SetupInChat
            disabled={disabled}
            onClick={() => {
              onClose();
              startInChat(name);
            }}
          />
        )
      }
      onTest={onTest}
      onSave={onSave}
      onClose={onClose}
    />
  );
}

/** A service from the catalog: its address is known, so only the key is asked for. */
function ServiceSetup({
  entry,
  draft,
  renew,
  origin,
  onTest,
  onSave,
  onChat,
  onRemove,
  onClose,
}: {
  entry: CatalogEntry;
  draft: ConnectorDraft;
  renew: boolean;
  origin: Origin | null;
  onTest: Parameters<typeof useTestedSave>[0];
  onSave: Parameters<typeof useTestedSave>[1];
  onChat: () => void;
  onRemove: (() => void) | undefined;
  onClose: () => void;
}) {
  const formId = useId();
  const [value, setValue] = useState('');
  const setup = useTestedSave(onTest, onSave);
  const [secret] = draft.secrets;
  const signIn = !!setup.check && !setup.check.ok && canSaveConnector(setup.check, true, !!secret);
  const title = renew ? `New key for ${entry.name}` : `Connect ${entry.name}`;
  const lead = <IntegrationMark name={entry.id} connectors={undefined} />;
  const close = () => {
    if (setup.phase !== 'saving') onClose();
  };
  if (!entry.setup)
    return (
      <Modal
        title={title}
        lead={lead}
        origin={origin}
        size="s"
        onClose={close}
        testId="service-setup"
        footer={
          <>
            <span className="sp" />
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button type="button" className="btn pri" onClick={onChat}>
              Use chat
            </button>
          </>
        }
      >
        <p className="m0 t2">An agent sets this up. You review it and add any keys yourself.</p>
      </Modal>
    );
  return (
    <Modal
      title={title}
      lead={lead}
      origin={origin}
      size="s"
      className="cn-dialog"
      onClose={close}
      testId="service-setup"
      footer={
        <SetupFooter
          form={formId}
          label={renew || !draft.enabled ? 'Save' : 'Connect'}
          setup={setup}
          signIn={signIn}
          disabled={!!secret && !value.trim()}
          lead={(disabled) =>
            renew ? (
              onRemove && (
                <button type="button" className="btn ghost danger" onClick={onRemove} disabled={disabled}>
                  Remove
                </button>
              )
            ) : (
              <SetupInChat onClick={onChat} disabled={disabled} />
            )
          }
          onClose={close}
        />
      }
    >
      <form
        id={formId}
        className="stack gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (setup.phase !== 'idle' || (secret && !value.trim())) return;
          void setup.submit(secret ? { ...draft, secrets: [{ ...secret, value, kept: false }] } : draft);
        }}
      >
        {secret ? (
          <label className="cn-fld">
            <span className="sm t2">{entry.keyLabel ?? secret.key}</span>
            <span className="in">
              <input
                type="password"
                autoComplete="off"
                className="grow"
                value={value}
                disabled={setup.phase === 'saving'}
                onChange={(e) => {
                  setup.edited();
                  setValue(e.currentTarget.value);
                }}
                data-testid="connector-secret"
              />
            </span>
          </label>
        ) : (
          <div className="stack gap-1">
            <code className="sm t2 cn-address">{draft.url || draft.command}</code>
            {draft.transport === 'stdio' && <span className="sm warn-t">Only run commands you trust.</span>}
          </div>
        )}
        <SetupFailure check={setup.check} saveFailed={setup.saveFailed} />
      </form>
    </Modal>
  );
}
