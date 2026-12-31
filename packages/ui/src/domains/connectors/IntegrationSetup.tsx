import type { Connector } from '@aieditor/shared';
import { useId, useState } from 'react';
import { Modal } from '../../design/Modal.tsx';
import type { Origin } from '../../design/motion.ts';
import './connectors.css';
import { ConnectorForm } from './ConnectorForm.tsx';
import { type CatalogEntry, catalogDraft, catalogEditDraft, connectorCatalog, entryOf } from './catalog.ts';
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
  const keyOnly = connector?.keyRejected && catalogEditDraft(connector).secrets.length === 1;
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
  onDone: (name: string) => void;
  onRemove?: (connector: Connector) => void;
  onClose: () => void;
}) {
  const { connectors = [], save } = useConnectors();
  const { testDraft, record } = useConnectorChecks();
  const startInChat = useStartConnectorSetup();
  const [target] = useState(() => setupFor(name, connectors));
  const { connector } = target;
  const onTest = (d: ConnectorDraft) => testDraft(d, connector);
  const onSave = async (d: ConnectorDraft, check: Parameters<typeof record>[1]) => {
    if (!(await save(d, connector))) return false;
    record(d.name.trim(), check);
    onDone(d.name.trim());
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
      lead={
        connector ? (
          onRemove && (
            <button type="button" className="btn ghost danger" onClick={() => onRemove(connector)}>
              Remove
            </button>
          )
        ) : (
          <SetupInChat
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
  onClose,
}: {
  entry: CatalogEntry;
  draft: ConnectorDraft;
  renew: boolean;
  origin: Origin | null;
  onTest: Parameters<typeof useTestedSave>[0];
  onSave: Parameters<typeof useTestedSave>[1];
  onChat: () => void;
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
              Set up in chat
            </button>
          </>
        }
      >
        <p className="m0 t2">
          {entry.name} needs a browser sign-in. An agent sets it up in a chat and you approve it.
        </p>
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
          label={renew ? 'Save' : 'Connect'}
          setup={setup}
          signIn={signIn}
          disabled={!!secret && !value.trim()}
          lead={!renew && <SetupInChat onClick={onChat} />}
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
            <span className="cn-lbl">{entry.keyLabel}</span>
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
          <p className="m0 mono sm t2 cn-address">{draft.url || draft.command}</p>
        )}
        <SetupFailure check={setup.check} saveFailed={setup.saveFailed} />
      </form>
    </Modal>
  );
}
