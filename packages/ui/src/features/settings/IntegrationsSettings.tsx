import type { Connector, InstalledPlugin } from '@aieditor/shared';
import { APP_NAME } from '@aieditor/shared';
import { useCallback, useEffect, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { Segmented } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Glyph, SettingsGroup } from '../../design/layout.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { Menu } from '../../design/Popover.tsx';
import { StatusNote } from '../../design/StatusNote.tsx';
import { ConnectorForm } from '../../domains/connectors/ConnectorForm.tsx';
import {
  type CatalogEntry,
  catalogDraft,
  catalogEditDraft,
  connectorCatalog,
  installedEntry,
  matchesIntegration,
} from '../../domains/connectors/catalog.ts';
import {
  useConnectorChecks,
  useConnectors,
  usePlugins,
  useStartConnectorSetup,
} from '../../domains/connectors/data.ts';
import { connectorDetail, connectorKind, EMPTY_DRAFT } from '../../domains/connectors/logic.ts';
import { matchesPlugin, type PluginReview, releaseKit } from '../../domains/connectors/plugins.ts';
import { useApp } from '../../state/app.tsx';
import { useOverlays } from '../../state/overlays.ts';
import {
  CatalogDetails,
  ConnectUsingAgent,
  IntegrationDetails,
  IntegrationHealth,
} from './IntegrationDetails.tsx';
import { IntegrationImport } from './IntegrationImport.tsx';
import { IssueAccess } from './IssueAccess.tsx';
import { PluginDialog } from './PluginDialog.tsx';
import { PluginRows, PluginTile } from './PluginEntries.tsx';
import './integrations.css';

type Dialog =
  | { kind: 'import' }
  | { kind: 'plugin'; review?: PluginReview }
  | { kind: 'details'; name: string }
  | { kind: 'catalog'; entry: CatalogEntry }
  | { kind: 'setup'; editing?: Connector; entry?: CatalogEntry }
  | { kind: 'remove'; connector: Connector };

const EMPTY: Connector[] = [];

export function IntegrationsSettings({
  resume,
  onPreview,
}: {
  resume?: PluginReview;
  onPreview: (review: PluginReview) => void;
}) {
  const { value: plugins, loading: loadingPlugins, error: pluginError, reload: reloadPlugins } = usePlugins();
  const [filter, setFilter] = useState<'all' | 'servers' | 'plugins'>('all');
  const {
    connectors,
    error: connectorError,
    loading,
    reload,
    save,
    saving,
    setEnabled,
    changing,
    remove,
    removing,
  } = useConnectors();
  const error = connectorError ?? pluginError;
  const [retry, retrying] = useAction(() => Promise.all([reload(), reloadPlugins()]));
  const { checks, test, testDraft, observe } = useConnectorChecks();
  const { conn, repo, toast } = useApp();
  const { integrationDetail } = useOverlays();
  const [page, setPage] = useState<'installed' | 'discover'>('installed');
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(
    resume
      ? { kind: 'plugin', review: resume }
      : integrationDetail
        ? { kind: 'details', name: integrationDetail }
        : null,
  );
  const installed = connectors ?? EMPTY;
  const manualServers = installed.filter((c) => !c.plugin);
  const total = manualServers.length + (plugins?.length ?? 0);
  const pluginDetails = (p: InstalledPlugin) =>
    setDialog({ kind: 'plugin', review: { manifest: p.manifest, installed: p, source: 'Installed' } });
  const visiblePlugins =
    filter === 'servers' ? [] : (plugins ?? []).filter((p) => matchesPlugin(query, p.manifest));
  const bundled = plugins?.find((p) => p.manifest.id === releaseKit.id);
  const showBundle = filter !== 'servers' && matchesPlugin(query, releaseKit);
  const findCatalog = (c: Connector) => connectorCatalog.find((entry) => installedEntry(entry, [c]));
  const details = (name: string) => setDialog({ kind: 'details', name });
  const selected = dialog?.kind === 'details' ? manualServers.find((c) => c.name === dialog.name) : undefined;
  const manual = () => setDialog({ kind: 'setup' });
  const close = () => setDialog(null);
  const switchPage = (next: typeof page) => {
    setQuery('');
    setPage(next);
  };
  const usingAgent = useStartConnectorSetup();
  const closeAdd = useCallback(() => openAdd(null), []);
  const [addAnchor, openAdd] = useState<HTMLButtonElement | null>(null);
  useEffect(() => {
    // Opening issue access must never start an MCP command or contact a saved endpoint.
    if (connectors && conn === 'open' && !loading) observe(connectors);
  }, [conn, loading, connectors, observe]);
  const add = (
    <button type="button" className="btn sm" onClick={manual} data-testid="connector-add">
      <Icon name="plus" size="s" /> Add manually
    </button>
  );
  const importer = (
    <button type="button" className="btn sm" onClick={() => setDialog({ kind: 'import' })}>
      <Icon name="download" size="s" /> Import
    </button>
  );
  const firstUse = page === 'installed' && !!connectors && !!plugins && !total && !error;
  const builder = (
    <button type="button" className="btn sm" onClick={() => setDialog({ kind: 'plugin' })}>
      <Icon name="layers" size="s" />
      Create a {APP_NAME} plugin
    </button>
  );
  const visible =
    filter === 'plugins'
      ? []
      : manualServers.filter((c) =>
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
    return (c.enabled || c.automation) && check && check !== 'testing' && !check.ok;
  };
  const groups = [
    { title: 'Needs attention', connectors: visible.filter(needsAttention) },
    { title: 'MCP servers', connectors: visible.filter((c) => !needsAttention(c)) },
  ];
  const catalog =
    filter === 'plugins'
      ? []
      : connectorCatalog
          .map((entry) => ({ entry, existing: installedEntry(entry, manualServers) }))
          .filter(({ entry }) => matchesIntegration(query, entry.name, entry.description, 'MCP server'))
          .sort((a, b) => Number(!!a.existing) - Number(!!b.existing));

  return (
    <div className="cn-settings stack gap-4" data-testid="connectors">
      <div className="settings-toolbar">
        <Segmented
          ariaLabel="Integration pages"
          value={page}
          options={[
            { value: 'installed', label: connectors && plugins ? `Installed ${total}` : 'Installed' },
            { value: 'discover', label: 'Discover' },
          ]}
          onChange={switchPage}
        />
        <div className="row wrap gap-2">
          {importer}
          {!firstUse && (
            <>
              <button
                type="button"
                className="btn sm pri"
                aria-haspopup="menu"
                aria-expanded={!!addAnchor}
                onClick={(e) => openAdd(addAnchor ? null : e.currentTarget)}
              >
                <Icon name="plus" size="s" /> Add integration
              </button>
              {addAnchor && (
                <Menu
                  anchor={addAnchor}
                  align="right"
                  onClose={closeAdd}
                  items={[
                    { label: 'Browse catalog', icon: 'search', run: () => switchPage('discover') },
                    { label: 'Add manually', icon: 'plus', testid: 'connector-add', run: manual },
                    { label: 'Connect using agent', icon: 'agent', run: () => usingAgent() },
                  ]}
                />
              )}
            </>
          )}
        </div>
      </div>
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
            {builder}
          </div>
        </div>
      ) : (
        <>
          <div className="settings-toolbar cn-filters">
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
            <Segmented
              ariaLabel="Integration type"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: 'All' },
                { value: 'servers', label: 'MCP servers' },
                { value: 'plugins', label: 'Plugins' },
              ]}
            />
          </div>
          {page === 'installed' && (!connectors || !plugins) && !error && (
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
                          <b className="cn-address">{c.name}</b>
                          <span className="xs t2">
                            {`Chats ${c.enabled ? 'on' : 'off'} · Automations ${c.automation ? 'on' : 'off'}`}
                          </span>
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
          {page === 'installed' && !!visiblePlugins.length && (
            <PluginRows
              plugins={visiblePlugins}
              connectors={installed}
              checks={checks}
              onOpen={pluginDetails}
            />
          )}
          {page === 'discover' && (catalog.length > 0 || showBundle) && (
            <div className="cn-catalog">
              {showBundle && (
                <PluginTile
                  bundled={bundled}
                  disabled={loadingPlugins || !plugins}
                  onOpen={() =>
                    bundled
                      ? pluginDetails(bundled)
                      : setDialog({
                          kind: 'plugin',
                          review: { source: `${APP_NAME} catalog`, manifest: releaseKit },
                        })
                  }
                />
              )}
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
                    {!existing && entry.setup && (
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
          {(page === 'discover'
            ? !catalog.length && !showBundle
            : !!connectors && !!plugins && !visible.length && !visiblePlugins.length) && (
            <div className="cn-hero settings-surface">
              <b>
                {query.trim()
                  ? 'No matches'
                  : filter === 'plugins'
                    ? 'No plugins installed'
                    : 'No standalone MCP servers'}
              </b>
              {filter !== 'plugins' && (
                <>
                  <p>Ask an agent to find the setup instructions for a service.</p>
                  <ConnectUsingAgent onClick={() => usingAgent()} />
                </>
              )}
              {!!query && (
                <button type="button" className="btn sm ghost" onClick={() => setQuery('')}>
                  Clear search
                </button>
              )}
            </div>
          )}
        </>
      )}
      {!firstUse && filter === 'plugins' && <div className="row">{builder}</div>}
      {page === 'installed' && total > 0 && (
        <div className="row wrap gap-2">
          <span className="grow sm t2">Changes apply when an agent starts or restarts.</span>
          <button type="button" className="btn ghost sm" onClick={() => switchPage('discover')}>
            Discover more <Icon name="right" size="s" />
          </button>
        </div>
      )}
      {page === 'installed' && <IssueAccess />}
      {dialog?.kind === 'import' && (
        <IntegrationImport
          key={`${repo?.id ?? ''}:${conn}`}
          repoId={repo?.id}
          installed={conn === 'open' && !connectorError ? connectors : undefined}
          saving={saving}
          onExisting={(c) => {
            if (!c.plugin) details(c.name);
            else {
              const plugin = plugins?.find((p) => p.manifest.id === c.plugin?.id);
              if (plugin) pluginDetails(plugin);
              else {
                close();
                switchPage('installed');
                setFilter('plugins');
              }
            }
          }}
          onTest={(d, reviewed) => testDraft(d, undefined, reviewed)}
          onSave={async (d, reviewed) => !!(await save(d, undefined, reviewed))}
          onSaved={(name) => {
            setFilter('all');
            switchPage('installed');
            details(name);
            toast(`${name} saved. Running agents pick up changes when they restart.`);
          }}
          onClose={close}
        />
      )}
      {dialog?.kind === 'plugin' && (
        <PluginDialog
          initial={dialog.review}
          plugins={plugins}
          check={checks.get(dialog.review?.installed?.manifest.mcpServers[0]?.name ?? '')}
          onTest={(name) => void test(name)}
          onClose={close}
          onPreview={onPreview}
          onDone={(message) => {
            close();
            setFilter('plugins');
            switchPage('installed');
            toast(`${message} Running agents pick up changes when they restart.`);
          }}
        />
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
          changing={changing}
          onEnable={(on, automation) => void setEnabled(selected, on, automation)}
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
            dialog.editing
              ? catalogEditDraft(dialog.editing)
              : dialog.entry
                ? catalogDraft(dialog.entry)
                : EMPTY_DRAFT
          }
          editing={dialog.editing?.name}
          {...(dialog.editing?.automation
            ? { reviewNote: 'Changing the name, server setup or credentials turns off automation access.' }
            : {})}
          {...(dialog.entry ? { source: `${APP_NAME} catalog` } : {})}
          taken={installed.filter((c) => c.name !== dialog.editing?.name).map((c) => c.name)}
          busy={saving}
          pasteActions={
            !dialog.editing &&
            !dialog.entry && (
              <>
                {importer}
                {builder}
              </>
            )
          }
          onClose={() => {
            if (dialog.editing) details(dialog.editing.name);
            else if (dialog.entry) setDialog({ kind: 'catalog', entry: dialog.entry });
            else close();
          }}
          onTest={(d) => testDraft(d, dialog.editing)}
          onSave={async (d) => {
            if (!(await save(d, dialog.editing))) return false;
            const name = d.name.trim();
            setFilter('all');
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
          body={`${APP_NAME} will delete this setup and its saved credentials. Agents stop receiving this server when they start or restart.`}
          confirmLabel="Remove"
          danger
          busy={removing}
          onCancel={() => details(dialog.connector.name)}
          onConfirm={async () => {
            if (!(await remove(dialog.connector))) return;
            close();
            toast(`${dialog.connector.name} removed. Running agents pick up changes when they restart.`);
          }}
          testId="connector-remove"
        />
      )}
    </div>
  );
}
