import type { Connector } from '@aieditor/shared';
import { useEffect, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { Segmented } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Glyph, SettingsGroup } from '../../design/layout.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { StatusNote } from '../../design/StatusNote.tsx';
import { ConnectorForm } from '../../domains/connectors/ConnectorForm.tsx';
import {
  type CatalogEntry,
  catalogDraft,
  connectorCatalog,
  installedEntry,
  matchesIntegration,
} from '../../domains/connectors/catalog.ts';
import { useConnectorChecks, useConnectors, useStartConnectorSetup } from '../../domains/connectors/data.ts';
import { connectorDetail, connectorKind, draftOf, EMPTY_DRAFT } from '../../domains/connectors/logic.ts';
import { useApp } from '../../state/app.tsx';
import { useOverlays } from '../../state/overlays.ts';
import {
  CatalogDetails,
  ConnectUsingAgent,
  IntegrationDetails,
  IntegrationHealth,
} from './IntegrationDetails.tsx';
import './integrations.css';

type Dialog =
  | { kind: 'details'; name: string }
  | { kind: 'catalog'; entry: CatalogEntry }
  | { kind: 'setup'; editing?: Connector; entry?: CatalogEntry }
  | { kind: 'remove'; connector: Connector };

const EMPTY: Connector[] = [];

export function IntegrationsSettings() {
  const { connectors, error, loading, reload, save, saving, setEnabled, remove, removing } = useConnectors();
  const [retry, retrying] = useAction(reload);
  const { checks, test, testDraft, observe } = useConnectorChecks();
  const { conn, toast } = useApp();
  const { integrationDetail } = useOverlays();
  const [page, setPage] = useState<'installed' | 'discover'>('installed');
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(
    integrationDetail ? { kind: 'details', name: integrationDetail } : null,
  );
  const installed = connectors ?? EMPTY;
  const findCatalog = (c: Connector) => connectorCatalog.find((entry) => installedEntry(entry, [c]));
  const details = (name: string) => setDialog({ kind: 'details', name });
  const selected = dialog?.kind === 'details' ? installed.find((c) => c.name === dialog.name) : undefined;
  const manual = () => setDialog({ kind: 'setup' });
  const close = () => setDialog(null);
  const switchPage = (next: typeof page) => {
    setQuery('');
    setPage(next);
  };
  const usingAgent = useStartConnectorSetup();
  useEffect(() => {
    if (!connectors || page !== 'installed' || conn !== 'open' || loading || saving || removing) return;
    observe(connectors);
    for (const c of connectors) if (c.enabled && !checks.has(c.name)) void test(c.name);
  }, [page, conn, loading, saving, removing, connectors, observe, checks, test]);
  const add = (
    <button type="button" className="btn sm" onClick={manual} data-testid="connector-add">
      <Icon name="plus" size="s" /> Add manually
    </button>
  );
  const firstUse = page === 'installed' && !!connectors && !installed.length && !error;
  const visible = installed.filter((c) =>
    matchesIntegration(
      query,
      c.name,
      connectorKind(c),
      connectorDetail(c),
      findCatalog(c)?.description ?? '',
    ),
  );
  const needsAttention = (c: Connector) => {
    const check = checks.get(c.name);
    return c.enabled && check && check !== 'testing' && !check.ok;
  };
  const groups = [
    { title: 'Needs attention', connectors: visible.filter(needsAttention) },
    { title: 'MCP servers', connectors: visible.filter((c) => !needsAttention(c)) },
  ];
  const catalog = connectorCatalog
    .map((entry) => ({ entry, existing: installedEntry(entry, installed) }))
    .filter(({ entry }) => matchesIntegration(query, entry.name, entry.description, 'MCP server'))
    .sort((a, b) => Number(!!a.existing) - Number(!!b.existing));

  return (
    <div className="cn-settings stack gap-4" data-testid="connectors">
      <header className="settings-hd">
        <span className="settings-path">Tools &amp; guidance / Integrations</span>
        <div className="cn-heading row wrap gap-2">
          <h2 className="grow">Integrations</h2>
          {!firstUse && (
            <div className="row wrap gap-2">
              {add}
              <ConnectUsingAgent onClick={() => usingAgent()} />
            </div>
          )}
        </div>
        <span className="t3 xs">Connect tools to use across your agents.</span>
      </header>
      <Segmented
        ariaLabel="Integration pages"
        value={page}
        options={[
          { value: 'installed', label: connectors ? `Installed ${installed.length}` : 'Installed' },
          { value: 'discover', label: 'Discover' },
        ]}
        onChange={switchPage}
      />
      {error && (
        <StatusNote title="Couldn’t load installed integrations" tone="error">
          <div className="row wrap gap-2">
            {error.message}
            <button type="button" className="btn sm" disabled={retrying} onClick={() => void retry()}>
              {retrying ? 'Loading…' : 'Retry'}
            </button>
          </div>
        </StatusNote>
      )}
      {firstUse ? (
        <div className="cn-hero settings-surface" data-testid="connectors-empty">
          <Glyph icon="link" size="l" />
          <h3>Connect your first tool</h3>
          <p>
            Tell an agent what you need in chat. It will prepare the setup for you to review before saving.
          </p>
          <ConnectUsingAgent onClick={() => usingAgent()} />
          <div className="row wrap gap-2">
            <button type="button" className="btn sm ghost" onClick={() => switchPage('discover')}>
              <Icon name="search" size="s" /> Browse catalog
            </button>
            {add}
          </div>
        </div>
      ) : (
        <>
          <label className="cn-search in">
            <Icon name="search" size="s" />
            <input
              type="search"
              aria-label="Search integrations"
              placeholder={page === 'discover' ? 'Search catalog…' : 'Search installed…'}
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
            />
          </label>
          {page === 'installed' && !connectors && !error && (
            <span className="sm t2" role="status">
              Loading integrations…
            </span>
          )}
          {page === 'installed' &&
            groups.map(
              (group) =>
                group.connectors.length > 0 && (
                  <SettingsGroup key={group.title} title={group.title}>
                    {group.connectors.map((c) => (
                      <button
                        key={c.name}
                        type="button"
                        className="settings-row cn-entry"
                        onClick={() => details(c.name)}
                        data-testid="connector-row"
                      >
                        <Glyph icon={findCatalog(c)?.icon ?? 'link'} size="l" />
                        <span className="stack grow min0">
                          <b>{c.name}</b>
                          <span className="sm t2 cn-address">
                            {connectorKind(c)} · {connectorDetail(c)}
                          </span>
                        </span>
                        <IntegrationHealth connector={c} check={checks.get(c.name)} />
                        <Icon name="cr" size="s" />
                      </button>
                    ))}
                  </SettingsGroup>
                ),
            )}
          {page === 'discover' && catalog.length > 0 && (
            <div className="cn-catalog">
              {catalog.map(({ entry, existing }) => (
                <article key={entry.id} className="cn-tile stack gap-3 settings-surface">
                  <div className="row gap-2">
                    <Glyph icon={entry.icon} size="l" />
                    <div className="stack grow min0">
                      <b>{entry.name}</b>
                      <span className="sm t2">MCP server</span>
                    </div>
                    {existing && <span className="sm t2">Installed</span>}
                  </div>
                  <p className="m0 sm t2 grow">{entry.description}</p>
                  <div className="row wrap gap-2">
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() =>
                        existing ? details(existing.name) : setDialog({ kind: 'catalog', entry })
                      }
                    >
                      {existing ? 'Manage' : 'Details'}
                    </button>
                    {!existing && entry.id === 'context7' && (
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => setDialog({ kind: 'setup', entry })}
                      >
                        Quick setup
                      </button>
                    )}
                    {!existing && <ConnectUsingAgent secondary onClick={() => usingAgent(entry.name)} />}
                  </div>
                </article>
              ))}
            </div>
          )}
          {(page === 'discover' ? !catalog.length : !!query.trim() && !!connectors && !visible.length) && (
            <div className="cn-hero settings-surface">
              <b>No matches</b>
              <p>Ask an agent to find the setup instructions for a service.</p>
              <ConnectUsingAgent onClick={() => usingAgent()} />
              <button type="button" className="btn sm ghost" onClick={() => setQuery('')}>
                Clear search
              </button>
            </div>
          )}
        </>
      )}
      {page === 'installed' && installed.length > 0 && (
        <div className="row wrap gap-2">
          <span className="grow sm t2">Changes apply when an agent starts or restarts.</span>
          <button type="button" className="btn ghost sm" onClick={() => switchPage('discover')}>
            Discover more <Icon name="right" size="s" />
          </button>
        </div>
      )}
      {selected && (
        <IntegrationDetails
          key={selected.name}
          connector={selected}
          catalog={findCatalog(selected)}
          check={checks.get(selected.name)}
          onClose={close}
          onEdit={() => setDialog({ kind: 'setup', editing: selected })}
          onRemove={() => setDialog({ kind: 'remove', connector: selected })}
          onTest={() => void test(selected.name)}
          onEnable={(on) => setEnabled(selected.name, on)}
        />
      )}
      {dialog?.kind === 'catalog' && (
        <CatalogDetails
          entry={dialog.entry}
          onClose={close}
          onAgent={() => usingAgent(dialog.entry.name)}
          onSetup={() => setDialog({ kind: 'setup', entry: dialog.entry })}
        />
      )}
      {dialog?.kind === 'setup' && (
        <ConnectorForm
          draft={
            dialog.editing ? draftOf(dialog.editing) : dialog.entry ? catalogDraft(dialog.entry) : EMPTY_DRAFT
          }
          editing={dialog.editing?.name}
          {...(dialog.entry ? { source: 'Cadre catalog' } : {})}
          taken={installed.filter((c) => c.name !== dialog.editing?.name).map((c) => c.name)}
          busy={saving}
          onClose={() => {
            if (dialog.editing) details(dialog.editing.name);
            else if (dialog.entry) setDialog({ kind: 'catalog', entry: dialog.entry });
            else close();
          }}
          onTest={(d) => testDraft(d, dialog.editing?.name)}
          onSave={async (d) => {
            if (!(await save(d, dialog.editing?.name))) return false;
            const name = d.name.trim();
            switchPage('installed');
            details(name);
            toast(`${name} saved. Running agents pick up changes when they restart.`);
            return true;
          }}
        />
      )}
      {dialog?.kind === 'remove' && (
        <ConfirmModal
          title={`Remove ${dialog.connector.name}?`}
          glyph="trash"
          glyphTone="bad"
          body="Cadre will delete this setup and its saved credentials. Agents stop receiving this server when they start or restart."
          confirmLabel="Remove"
          danger
          busy={removing}
          onCancel={() => details(dialog.connector.name)}
          onConfirm={async () => {
            if (!(await remove(dialog.connector.name))) return;
            close();
            toast(`${dialog.connector.name} removed. Running agents pick up changes when they restart.`);
          }}
          testId="connector-remove"
        />
      )}
    </div>
  );
}
