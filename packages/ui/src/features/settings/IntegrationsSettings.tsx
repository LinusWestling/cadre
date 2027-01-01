import type { Connector } from '@aieditor/shared';
import { useEffect, useState } from 'react';
import { Toggle } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Empty, SettingsGroup, SettingsRow } from '../../design/layout.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import type { Origin } from '../../design/motion.ts';
import { StatusNote } from '../../design/StatusNote.tsx';
import { useAutomations } from '../../domains/automations/data.ts';
import { connectorCatalog, installedEntry } from '../../domains/connectors/catalog.ts';
import { useConnectorChecks, useConnectorSwitches, useConnectors } from '../../domains/connectors/data.ts';
import { connectorHealth } from '../../domains/connectors/health.ts';
import { IntegrationMark } from '../../domains/connectors/IntegrationMark.tsx';
import { IntegrationSetup } from '../../domains/connectors/IntegrationSetup.tsx';
import { connectorDetail } from '../../domains/connectors/logic.ts';
import { toolOf } from '../../domains/connectors/tools.ts';
import { useApp } from '../../state/app.tsx';
import { useOverlays } from '../../state/overlays.ts';
import { IntegrationImport } from './IntegrationImport.tsx';

type Dialog =
  | { kind: 'import' }
  | { kind: 'setup'; name?: string; origin: Origin | null }
  | { kind: 'remove'; connector: Connector };

export function integrationSaved(label: string, enabled: boolean) {
  return enabled ? `${label} is available in new sessions.` : `${label} saved.`;
}

export function usedBy(jobs: readonly { name: string; integration?: string | undefined }[], name: string) {
  const [first, ...rest] = jobs.filter((job) => job.integration === name);
  if (!first) return;
  return `Used by ${first.name}${rest.length ? ` and ${rest.length} more` : ''}`;
}

const originOf = (e: { detail: number; currentTarget: HTMLElement }) =>
  e.detail ? e.currentTarget.getBoundingClientRect() : null;

export function IntegrationsSettings() {
  const { connectors, error, loading, reload, save, remove, removing } = useConnectors();
  const { checks, testDraft, record, observe } = useConnectorChecks();
  const switches = useConnectorSwitches();
  const { jobs } = useAutomations();
  const { conn, repo, toast } = useApp();
  const { integrationDetail } = useOverlays();
  const [dialog, setDialog] = useState<Dialog | null>(
    integrationDetail ? { kind: 'setup', name: integrationDetail, origin: null } : null,
  );
  useEffect(() => {
    // Opening this page must never start an MCP command or contact a saved endpoint.
    if (connectors && conn === 'open' && !loading) observe(connectors);
  }, [conn, loading, connectors, observe]);
  const close = () => setDialog((current) => (current === dialog ? null : current));
  const saved = (name: string, enabled: boolean) => {
    close();
    toast(integrationSaved(toolOf(name, connectors).label, enabled));
  };
  const more = connectors && connectorCatalog.filter((entry) => !installedEntry(entry, connectors));

  const actions = (
    <div className="row gap-2">
      <button
        type="button"
        className="btn sm"
        disabled={!connectors || loading || !!error || conn !== 'open'}
        onClick={() => setDialog({ kind: 'import' })}
      >
        <Icon name="download" size="s" /> Import
      </button>
      <button
        type="button"
        className="btn sm pri"
        disabled={!connectors}
        onClick={(e) => setDialog({ kind: 'setup', origin: originOf(e) })}
        data-testid="connector-add"
      >
        <Icon name="plus" size="s" /> Add
      </button>
    </div>
  );
  const catalog = more?.map((entry) => (
    <SettingsRow
      key={entry.id}
      label={entry.name}
      icon={<IntegrationMark name={entry.id} connectors={undefined} />}
    >
      <button
        type="button"
        className="btn sm"
        aria-label={`Connect ${entry.name}`}
        onClick={(e) => setDialog({ kind: 'setup', name: entry.id, origin: originOf(e) })}
      >
        Connect
      </button>
    </SettingsRow>
  ));

  return (
    <div className="stack gap-4" data-testid="connectors">
      <SettingsGroup title={connectors?.length ? 'Installed' : 'Connect'} action={actions}>
        {error && (
          <div className="settings-block">
            <StatusNote title="Couldn’t load integrations" tone="error">
              <div className="row wrap gap-2">
                {error.message}
                <button type="button" className="btn sm" onClick={() => void reload().catch(() => {})}>
                  Retry
                </button>
              </div>
            </StatusNote>
          </div>
        )}
        {!connectors && !error && <Empty>Loading integrations</Empty>}
        {connectors?.length === 0 && catalog}
        {connectors?.map((c) => {
          const on = switches.on(c);
          const { label } = toolOf(c.name, connectors);
          const health = on ? connectorHealth({ ...c, enabled: on }, checks.get(c.name)) : undefined;
          const open = (e: Parameters<typeof originOf>[0]) =>
            setDialog({ kind: 'setup', name: c.name, origin: originOf(e) });
          return (
            <SettingsRow
              key={c.name}
              label={label}
              hint={usedBy(jobs, c.name) ?? connectorDetail(c)}
              icon={<IntegrationMark name={c.name} connectors={connectors} />}
              testId="connector-row"
            >
              {health && (
                <span className="cn-state" data-testid="connector-state">
                  <Dot tone={health.tone} /> {health.label}
                </span>
              )}
              <Toggle on={on} label={label} onChange={(next) => switches.flip(c, next)} />
              <button
                type="button"
                className="btn sm"
                aria-label={`${on && c.keyRejected ? 'Replace key for' : 'Edit'} ${label}`}
                onClick={open}
              >
                {on && c.keyRejected ? 'New key' : 'Edit'}
              </button>
            </SettingsRow>
          );
        })}
      </SettingsGroup>
      {!!connectors?.length && !!catalog?.length && (
        <SettingsGroup title="Connect more">{catalog}</SettingsGroup>
      )}
      {dialog?.kind === 'import' && (
        <IntegrationImport
          key={`${repo?.id ?? ''}:${conn}`}
          repoId={repo?.id}
          installed={conn === 'open' && !error ? connectors : undefined}
          onExisting={(c) => setDialog({ kind: 'setup', name: c.name, origin: null })}
          onTest={(d, reviewed) => testDraft(d, undefined, reviewed)}
          onSave={async (d, reviewed, check) => {
            if (!(await save(d, undefined, reviewed))) return false;
            if (check) record(d.name.trim(), check);
            return true;
          }}
          onSaved={saved}
          onClose={close}
        />
      )}
      {dialog?.kind === 'setup' && connectors && (
        <IntegrationSetup
          key={dialog.name ?? ''}
          name={dialog.name}
          origin={dialog.origin}
          onDone={saved}
          onRemove={(connector) => setDialog({ kind: 'remove', connector })}
          onClose={close}
        />
      )}
      {dialog?.kind === 'remove' && (
        <ConfirmModal
          title={`Remove ${toolOf(dialog.connector.name, connectors).label}?`}
          glyph="trash"
          body={`Its saved keys are deleted.${usedBy(jobs, dialog.connector.name) ? ` ${usedBy(jobs, dialog.connector.name)}.` : ''}`}
          confirmLabel="Remove"
          danger
          busy={removing}
          onCancel={close}
          onConfirm={async () => {
            if (await remove(dialog.connector)) close();
          }}
          testId="connector-remove"
        />
      )}
    </div>
  );
}
