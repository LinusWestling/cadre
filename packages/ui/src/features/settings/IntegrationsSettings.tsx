import type { Connector } from '@aieditor/shared';
import { useEffect, useState } from 'react';
import { Toggle } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Icon } from '../../design/Icon.tsx';
import { SettingsGroup } from '../../design/layout.tsx';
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
import './integrations.css';

type Dialog =
  | { kind: 'import' }
  | { kind: 'setup'; name?: string; origin: Origin | null }
  | { kind: 'remove'; connector: Connector };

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
  const close = () => setDialog(null);
  const saved = (name: string) => {
    close();
    toast(`${toolOf(name, connectors).label} saved. New sessions use it.`);
  };
  const more = connectors && connectorCatalog.filter((entry) => !installedEntry(entry, connectors));

  return (
    <div className="cn-settings stack gap-4" data-testid="connectors">
      <div className="settings-toolbar">
        <span className="sp" />
        <button type="button" className="btn sm" onClick={() => setDialog({ kind: 'import' })}>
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
      {error && (
        <StatusNote title="Couldn’t load integrations" tone="error">
          <div className="row wrap gap-2">
            {error.message}
            <button type="button" className="btn sm" onClick={() => void reload().catch(() => {})}>
              Try again
            </button>
          </div>
        </StatusNote>
      )}
      {!connectors && !error && (
        <span className="sm t2" role="status">
          Loading…
        </span>
      )}
      {!!connectors?.length && (
        <div className="settings-surface">
          {connectors.map((c) => {
            const on = switches.on(c);
            const { label } = toolOf(c.name, connectors);
            const health = connectorHealth({ ...c, enabled: on }, checks.get(c.name));
            const open = (e: Parameters<typeof originOf>[0]) =>
              setDialog({ kind: 'setup', name: c.name, origin: originOf(e) });
            return (
              <div key={c.name} className={on ? 'cn-item' : 'cn-item off'} data-testid="connector-row">
                <button type="button" className="bare cn-open" onClick={open}>
                  <IntegrationMark name={c.name} connectors={connectors} />
                  <span className="stack min0">
                    <b className="ell">{label}</b>
                    <span className="sm t2 ell">{usedBy(jobs, c.name) ?? connectorDetail(c)}</span>
                  </span>
                </button>
                {on && c.keyRejected ? (
                  <button type="button" className="btn sm" onClick={open}>
                    New key
                  </button>
                ) : (
                  health && (
                    <span className="cn-state" data-testid="connector-state">
                      <Dot tone={health.tone} /> {health.label}
                    </span>
                  )
                )}
                <Toggle on={on} label={label} onChange={(next) => switches.flip(c, next)} />
              </div>
            );
          })}
        </div>
      )}
      {!!more?.length && (
        <SettingsGroup title={connectors?.length ? 'Connect more' : 'Connect'}>
          <div className="cn-catalog">
            {more.map((entry) => (
              <div key={entry.id} className="cn-service">
                <IntegrationMark name={entry.id} connectors={undefined} />
                <span className="stack grow min0">
                  <b>{entry.name}</b>
                  <span className="sm t2">{entry.description}</span>
                </span>
                <button
                  type="button"
                  className="btn sm"
                  aria-label={`Connect ${entry.name}`}
                  onClick={(e) => setDialog({ kind: 'setup', name: entry.id, origin: originOf(e) })}
                >
                  Connect
                </button>
              </div>
            ))}
          </div>
        </SettingsGroup>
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
            record(d.name.trim(), check);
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
