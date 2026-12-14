import { APP_NAME, type Connector } from '@aieditor/shared';
import { useEffect, useState } from 'react';
import { IconButton, Toggle } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Icon } from '../../design/Icon.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { CheckResult, ConnectorForm } from '../../domains/connectors/ConnectorForm.tsx';
import { type CheckState, useConnectorChecks, useConnectors } from '../../domains/connectors/data.ts';
import {
  checkSummary,
  connectorDetail,
  connectorKind,
  draftOf,
  EMPTY_DRAFT,
} from '../../domains/connectors/logic.ts';

function State({ on, check }: { on: boolean; check?: CheckState }) {
  if (check === 'testing')
    return (
      <span className="cn-state" role="status">
        <Dot tone="run" />
        Testing…
      </span>
    );
  if (!check)
    return (
      <span className="cn-state">
        <Dot tone="idle" />
        {on ? 'Not tested yet' : 'Off'}
      </span>
    );
  return (
    <span className={`cn-state${check.ok ? '' : ' bad'}`} role="status" data-testid="connector-state">
      <Dot tone={check.ok ? 'ok' : 'warn'} />
      {check.ok ? checkSummary(check) : 'Not working'}
    </span>
  );
}

/** Settings → Connectors: MCP servers connected once here and handed to every agent, whatever the harness. */
export function ConnectorsSettings() {
  const { connectors, error, save, saving, setEnabled, remove, removing } = useConnectors();
  const { checks, test, testDraft, forget } = useConnectorChecks();
  /** The connector being edited, 'new' for the add form. */
  const [form, setForm] = useState<Connector | 'new' | null>(null);
  const [removal, setRemoval] = useState<Connector | null>(null);
  const editing = form && form !== 'new' ? form : undefined;

  // Opening the page answers "does it work?" for each connector that is on, once per app run.
  useEffect(() => {
    for (const c of connectors ?? []) if (c.enabled && !(c.name in checks)) void test(c.name);
  }, [connectors, test, checks]);

  return (
    <>
      <div className="card pad stack gap-2" data-testid="connectors">
        <div className="row">
          <b className="sm grow">Connectors</b>
          <button
            type="button"
            className="btn sm pri"
            onClick={() => setForm('new')}
            data-testid="connector-add"
          >
            <Icon name="plus" size="s" />
            Add connector
          </button>
        </div>
        <p className="m0 t2 sm">
          A connector gives your agents a service to use as a tool, such as looking up docs or fetching
          designs (the technical name is an MCP server). Add it once here and every agent gets it: Claude,
          Codex, Gemini, Kimi and MiniMax.
        </p>
        {error && <div className="warn-t sm">{error.message}</div>}
        {!connectors && !error && <div className="t3 sm">Loading connectors…</div>}
        {connectors && !connectors.length && (
          <ol className="cn-how" data-testid="connectors-empty">
            <li>Press “Add connector” and pick a service, or paste the setup from its docs.</li>
            <li>Add the API key if the service gave you one, then press “Test connection”.</li>
            <li>Start a new session. The agent can now use the service’s tools.</li>
          </ol>
        )}
        <div>
          {connectors?.map((c) => {
            const check = checks[c.name];
            return (
              <div key={c.name} className="cn-row" data-testid="connector-row">
                <Toggle
                  on={c.enabled}
                  onChange={(on) => void setEnabled(c.name, on)}
                  label={`Use ${c.name} in new sessions`}
                  size="s"
                />
                <div className="cn-row-main">
                  <b className="sm">{c.name}</b>
                  <span className="t3 xs ell" title={connectorDetail(c)}>
                    {connectorKind(c)} · <span className="mono">{connectorDetail(c)}</span>
                  </span>
                  <State on={c.enabled} check={check} />
                  {check && check !== 'testing' && !check.ok && <CheckResult check={check} />}
                </div>
                <button
                  type="button"
                  className="btn sm"
                  disabled={check === 'testing'}
                  onClick={() => void test(c.name)}
                  data-testid="connector-row-test"
                >
                  Test
                </button>
                <IconButton icon="edit" label={`Edit ${c.name}`} ghost size="s" onClick={() => setForm(c)} />
                <IconButton
                  icon="trash"
                  label={`Remove ${c.name}`}
                  ghost
                  size="s"
                  onClick={() => setRemoval(c)}
                />
              </div>
            );
          })}
        </div>
      </div>
      <div className="card pad stack gap-1">
        <b className="sm">Good to know</b>
        <p className="m0 t3 xs">
          {APP_NAME} hands the connectors that are on to each session when it starts. A change reaches new
          sessions, and a running session the next time its agent restarts. A service that signs you in
          through the browser instead of a key is signed in to by each agent the first time it uses it. The
          agents’ own config files are not touched.
        </p>
      </div>
      {form && (
        <ConnectorForm
          draft={editing ? draftOf(editing) : EMPTY_DRAFT}
          editing={editing?.name}
          taken={(connectors ?? []).filter((c) => c.name !== editing?.name).map((c) => c.name)}
          busy={saving}
          onClose={() => setForm(null)}
          onTest={(d) => testDraft(d, editing?.name)}
          onSave={async (d) => {
            if (!(await save(d, editing?.name))) return;
            setForm(null);
            // The saved connector is tested at once, so its row says whether it works.
            if (editing) forget(editing.name);
            void test(d.name.trim());
          }}
        />
      )}
      {removal && (
        <ConfirmModal
          title={`Remove ${removal.name}?`}
          body="New sessions will no longer get this server, and its saved values are deleted from this computer."
          glyph="trash"
          glyphTone="bad"
          confirmLabel="Remove"
          danger
          busy={removing}
          onCancel={() => setRemoval(null)}
          onConfirm={async () => {
            await remove(removal.name);
            forget(removal.name);
            setRemoval(null);
          }}
          testId="connector-remove"
        />
      )}
    </>
  );
}
