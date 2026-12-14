import { APP_NAME, type Connector } from '@aieditor/shared';
import { useState } from 'react';
import { IconButton, Toggle } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { ConnectorForm } from '../../domains/connectors/ConnectorForm.tsx';
import { useConnectors } from '../../domains/connectors/data.ts';
import { connectorDetail, draftOf, EMPTY_DRAFT } from '../../domains/connectors/logic.ts';

/** Settings → Connectors: MCP servers connected once here and handed to every agent, whatever the harness. */
export function ConnectorsSettings() {
  const { connectors, error, save, saving, setEnabled, remove, removing } = useConnectors();
  /** The connector being edited, 'new' for the add form. */
  const [form, setForm] = useState<Connector | 'new' | null>(null);
  const [removal, setRemoval] = useState<Connector | null>(null);
  const editing = form && form !== 'new' ? form : undefined;
  return (
    <>
      <div className="card pad stack gap-2" data-testid="connectors">
        <div className="row">
          <b className="sm grow">MCP servers</b>
          <button type="button" className="btn sm" onClick={() => setForm('new')} data-testid="connector-add">
            <Icon name="plus" size="s" />
            Add connector
          </button>
        </div>
        <p className="m0 t3 xs">
          Connect a server once and every agent can use its tools: Claude, Codex, Gemini, Kimi and MiniMax.
          {` ${APP_NAME}`} hands the servers that are on to each session when it starts, so a change applies
          to new sessions and to a session the next time its agent restarts. The agents’ own config files are
          not touched.
        </p>
        {error && <div className="warn-t sm">{error.message}</div>}
        {!connectors && !error && <div className="t3 sm">Loading connectors…</div>}
        {connectors && !connectors.length && (
          <div className="t3 sm">No connectors yet. Add one to give all your agents the same tools.</div>
        )}
        {connectors?.map((c) => (
          <div key={c.name} className="kn-line" data-testid="connector-row">
            <Toggle
              on={c.enabled}
              onChange={(on) => void setEnabled(c.name, on)}
              label={`Use ${c.name} in new sessions`}
              size="s"
            />
            <span className="mono sm">{c.name}</span>
            <span className="t3 xs ell grow mono" title={connectorDetail(c)}>
              {connectorDetail(c)}
            </span>
            <span className="t3 xs">{c.transport === 'stdio' ? 'command' : c.transport}</span>
            <IconButton icon="edit" label={`Edit ${c.name}`} ghost size="s" onClick={() => setForm(c)} />
            <IconButton
              icon="trash"
              label={`Remove ${c.name}`}
              ghost
              size="s"
              onClick={() => setRemoval(c)}
            />
          </div>
        ))}
      </div>
      <div className="card pad stack gap-1">
        <b className="sm">Good to know</b>
        <p className="m0 t3 xs">
          A server that asks you to sign in (OAuth) is signed in to by each agent the first time it uses the
          server. An agent that cannot reach web servers says so in the chat and skips them; servers started
          by a command work everywhere. Which servers a harness ends up with is listed under its tools in the
          profile menu.
        </p>
      </div>
      {form && (
        <ConnectorForm
          draft={editing ? draftOf(editing) : EMPTY_DRAFT}
          editing={editing?.name}
          taken={(connectors ?? []).filter((c) => c.name !== editing?.name).map((c) => c.name)}
          busy={saving}
          onClose={() => setForm(null)}
          onSave={async (d) => {
            if (await save(d, editing?.name)) setForm(null);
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
            setRemoval(null);
          }}
          testId="connector-remove"
        />
      )}
    </>
  );
}
