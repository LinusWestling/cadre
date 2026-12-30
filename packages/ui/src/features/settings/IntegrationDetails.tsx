import type { Connector } from '@aieditor/shared';
import { Toggle } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Glyph, SettingsGroup } from '../../design/layout.tsx';
import { Modal } from '../../design/Modal.tsx';
import { CheckResult } from '../../domains/connectors/ConnectorForm.tsx';
import type { CatalogEntry } from '../../domains/connectors/catalog.ts';
import type { CheckState } from '../../domains/connectors/data.ts';
import { connectorHealth } from '../../domains/connectors/health.ts';
import { connectorDetail, connectorKind } from '../../domains/connectors/logic.ts';

export function IntegrationHealth({ connector, check }: { connector: Connector; check?: CheckState }) {
  const { label, tone } = connectorHealth(connector.enabled || !!connector.automation, check);
  return (
    <span className="cn-state" data-testid="connector-state">
      <Dot tone={tone} /> {label}
    </span>
  );
}

export function ConnectUsingAgent({ onClick, secondary }: { onClick: () => void; secondary?: boolean }) {
  return (
    <button type="button" className={secondary ? 'btn sm' : 'btn sm pri'} onClick={onClick}>
      <Icon name="agent" size="s" /> Connect using agent
    </button>
  );
}

export function CatalogDetails({
  entry,
  onClose,
  onSetup,
  onAgent,
}: {
  entry: CatalogEntry;
  onClose: () => void;
  onSetup: () => void;
  onAgent: () => void;
}) {
  return (
    <Modal
      origin={null}
      title={entry.name}
      glyph={entry.icon}
      glyphTone="accent"
      closeButton
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onSetup}>
            Set up manually
          </button>
          <span className="sp" />
          <ConnectUsingAgent onClick={onAgent} />
        </>
      }
    >
      <div className="stack gap-3">
        <p className="m0">{entry.description}</p>
        <p className="m0 sm t2">MCP server · Available to compatible agents in new sessions</p>
        {entry.setup && (
          <span className="cn-address mono sm t2">{entry.setup.url ?? entry.setup.command}</span>
        )}
        <p className="m0 sm t2">
          Ask an agent to prepare the configuration for review, or enter the server setup yourself.
        </p>
      </div>
    </Modal>
  );
}

export function IntegrationDetails({
  connector,
  catalog,
  check,
  onClose,
  onEdit,
  onRemove,
  onTest,
  onEnable,
  changing,
}: {
  connector: Connector;
  catalog: CatalogEntry | undefined;
  check: CheckState | undefined;
  onClose: () => void;
  onEdit: () => void;
  onRemove: () => void;
  onTest: () => void;
  onEnable: (on: boolean, automation: boolean) => void;
  changing: boolean;
}) {
  const retry = check && check !== 'testing' && !check.ok;
  const hasKeys = !!(connector.headers.length || connector.env.length);
  const auth = retry && check.kind === 'sign_in';
  return (
    <Modal
      origin={null}
      title="Connection details"
      glyph="link"
      closeButton
      onClose={onClose}
      size="l"
      className="cn-dialog"
      testId="connector-details"
      footer={
        <>
          <button type="button" className="btn danger" disabled={changing} onClick={onRemove}>
            Remove
          </button>
          <span className="sp" />
          <button type="button" className="btn" disabled={changing} onClick={onEdit}>
            {auth && hasKeys ? 'Edit credentials' : 'Edit'}
          </button>
          <button
            type="button"
            className="btn pri"
            disabled={check === 'testing'}
            onClick={onTest}
            data-testid="connector-row-test"
          >
            {check === 'testing' ? 'Testing…' : retry ? 'Retry test' : 'Test connection'}
          </button>
        </>
      }
    >
      <div className="stack gap-3">
        <div className="row gap-2">
          <Glyph icon={catalog?.icon ?? 'link'} size="l" />
          <div className="stack grow min0">
            <b className="cn-address">{connector.name}</b>
            <span className="sm t2">{catalog?.description ?? 'MCP server'}</span>
          </div>
        </div>
        <SettingsGroup title="Connection">
          <div className="settings-row">
            <span className="t2">{connectorKind(connector)}</span>
            <span className="cn-address mono sm">{connectorDetail(connector)}</span>
          </div>
          <div className="settings-row">
            <span className="t2">Availability</span>
            <span className="sm">Compatible agents in new sessions</span>
          </div>
          <div className="settings-row">
            <span className="t2">Last check</span>
            <IntegrationHealth connector={connector} check={check} />
          </div>
          <div className="settings-row">
            <span className="grow t2">Chats</span>
            <Toggle
              on={connector.enabled}
              disabled={changing}
              onChange={(on) => onEnable(on, false)}
              label={`Use ${connector.name} in new sessions`}
              size="s"
            />
          </div>
          <div className="settings-row">
            <span className="grow t2">Automations</span>
            <Toggle
              on={!!connector.automation}
              disabled={changing}
              onChange={(on) => onEnable(on, true)}
              label={`Use ${connector.name} for automation drafts`}
              size="s"
            />
          </div>
        </SettingsGroup>
        {changing && (
          <span role="status" className="sm t2">
            Saving access…
          </span>
        )}
        {check && <CheckResult check={check} />}
        {retry && (
          <p className="m0 sm t2">
            {auth
              ? hasKeys
                ? 'Renew your credential with the provider. Update it here, then test the connection.'
                : 'If this service uses OAuth, sign in through your agent’s MCP sign-in flow. For services that use keys, add the credential and test again.'
              : 'Check the address or command and try again. Your saved setup is still here.'}
          </p>
        )}
        <span className="sm t2">Running agents pick up changes when they restart.</span>
      </div>
    </Modal>
  );
}
