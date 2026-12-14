import type { ConnectorTransport } from '@aieditor/shared';
import { useState } from 'react';
import { IconButton, Segmented } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import { type ConnectorDraft, draftProblem, parseSnippet, type SecretRow } from './logic.ts';

const KINDS: Array<{ value: ConnectorTransport; label: string; title: string }> = [
  { value: 'stdio', label: 'Command', title: 'A program on this computer (stdio)' },
  { value: 'http', label: 'Address', title: 'A server on the web (streamable HTTP)' },
  { value: 'sse', label: 'Address (SSE)', title: 'An older server on the web (SSE)' },
];

/** Add or edit one connector. `taken`: the other connectors' names. Stored values are never shown. */
export function ConnectorForm({
  draft,
  editing,
  taken,
  busy,
  onSave,
  onClose,
}: {
  draft: ConnectorDraft;
  /** The name of the connector being edited; absent when adding. */
  editing?: string;
  taken: readonly string[];
  busy: boolean;
  onSave: (d: ConnectorDraft) => void;
  onClose: () => void;
}) {
  const [d, setD] = useState(draft);
  const [snippet, setSnippet] = useState('');
  const [pasted, setPasted] = useState<'filled' | 'unreadable' | null>(null);
  const problem = draftProblem(d, taken);
  const stdio = d.transport === 'stdio';
  const what = stdio ? 'variable' : 'header';
  const setRow = (i: number, patch: Partial<SecretRow>) =>
    setD({ ...d, secrets: d.secrets.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  return (
    <Modal
      title={editing ? `Edit ${editing}` : 'Add a connector'}
      glyph="link"
      glyphTone="accent"
      size="l"
      onClose={onClose}
      testId="connector-form"
      footer={
        <>
          <span className="xs t3 grow">{problem}</span>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="connector-form"
            className="btn pri"
            disabled={busy || !!problem}
            data-testid="connector-save"
          >
            {editing ? 'Save' : 'Add connector'}
          </button>
        </>
      }
    >
      <form
        id="connector-form"
        className="stack gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!problem && !busy) onSave(d);
        }}
      >
        {!editing && (
          <div className="stack gap-1">
            <textarea
              className="in kn-ta mono"
              rows={2}
              aria-label="Paste a config"
              placeholder="Paste the server’s JSON config, command or address here to fill in the form"
              value={snippet}
              onChange={(e) => {
                const text = e.currentTarget.value;
                const next = parseSnippet(text);
                if (next) setD(next);
                // Typing by hand is not judged letter by letter; only a paste that cannot be read is.
                setPasted(next ? 'filled' : text.length - snippet.length > 8 ? 'unreadable' : null);
                setSnippet(next ? '' : text);
              }}
              data-testid="connector-paste"
            />
            {pasted && (
              <span className={`xs ${pasted === 'filled' ? 't3' : 'warn-t'}`}>
                {pasted === 'filled'
                  ? 'Filled in from what you pasted. Check it below.'
                  : 'Could not read that. Fill in the form below.'}
              </span>
            )}
          </div>
        )}
        <div className="row gap-1h wrap">
          <label className="in grow">
            <input
              value={d.name}
              onChange={(e) => setD({ ...d, name: e.currentTarget.value })}
              placeholder="Name, e.g. magic"
              aria-label="Name"
              className="grow mono"
              data-testid="connector-name"
            />
          </label>
          <Segmented
            value={d.transport}
            options={KINDS}
            ariaLabel="How to reach the server"
            size="s"
            // Stored values belong to the old kind (variables or headers): they are not carried over.
            onChange={(transport) => setD({ ...d, transport, secrets: d.secrets.filter((r) => !r.kept) })}
          />
        </div>
        {stdio ? (
          <label className="in">
            <input
              value={d.command}
              onChange={(e) => setD({ ...d, command: e.currentTarget.value })}
              placeholder="Command, e.g. npx -y some-mcp-server"
              aria-label="Command"
              className="grow mono"
              data-testid="connector-command"
            />
          </label>
        ) : (
          <label className="in">
            <input
              value={d.url}
              onChange={(e) => setD({ ...d, url: e.currentTarget.value })}
              placeholder="https://example.com/mcp"
              aria-label="Address"
              className="grow mono"
              data-testid="connector-url"
            />
          </label>
        )}
        <div className="stack gap-1">
          <span className="cap">{stdio ? 'Environment variables' : 'Request headers'}</span>
          {d.secrets.map((r, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity but their place
            <div key={i} className="row gap-1h">
              <label className="in grow">
                <input
                  value={r.key}
                  onChange={(e) => setRow(i, { key: e.currentTarget.value, kept: false })}
                  placeholder={stdio ? 'API_KEY' : 'Authorization'}
                  aria-label={`Name of ${what} ${i + 1}`}
                  className="grow mono"
                />
              </label>
              <label className="in grow">
                <input
                  type="password"
                  autoComplete="off"
                  value={r.value}
                  onChange={(e) => setRow(i, { value: e.currentTarget.value })}
                  placeholder={r.kept ? 'Saved. Type to replace it' : 'Value'}
                  aria-label={`Value of ${what} ${i + 1}`}
                  className="grow mono"
                />
              </label>
              <IconButton
                icon="x"
                label={`Remove ${what} ${i + 1}`}
                ghost
                size="s"
                onClick={() => setD({ ...d, secrets: d.secrets.filter((_, j) => j !== i) })}
              />
            </div>
          ))}
          <div className="row">
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => setD({ ...d, secrets: [...d.secrets, { key: '', value: '', kept: false }] })}
            >
              <Icon name="plus" size="s" />
              Add a {what}
            </button>
          </div>
        </div>
        <p className="m0 t3 xs">
          Values stay on this computer. They are given only to the agents’ own programs when a session starts,
          and are never shown again here or sent to a paired phone.
        </p>
      </form>
    </Modal>
  );
}
