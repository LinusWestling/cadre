import type { ConnectorCheck } from '@aieditor/shared';
import { type ReactNode, useRef, useState } from 'react';
import { ChoiceRow, IconButton } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import './connectors.css';
import {
  type ConnectorDraft,
  checkSummary,
  draftProblem,
  draftWarning,
  PRESETS,
  parseSnippet,
  pastedSetup,
  type SecretRow,
} from './logic.ts';

function Field({ label, help, children }: { label: string; help?: ReactNode; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the child passed in
    <label className="cn-fld">
      <span className="cn-lbl">{label}</span>
      {children}
      {help && <span className="cn-help">{help}</span>}
    </label>
  );
}

/** What a test found, in words: the result line, what to do about it, and the tools. */
export function CheckResult({ check }: { check: ConnectorCheck | 'testing' }) {
  if (check === 'testing')
    return (
      <div className="cn-check" role="status" data-testid="connector-check">
        <Dot tone="run" />
        <span className="cn-check-txt">
          <span>Connecting to the server…</span>
          <span className="cn-tools">A server started with npx can take a while the first time.</span>
        </span>
      </div>
    );
  return (
    <div
      className={`cn-check ${check.ok ? 'ok' : 'bad'}`}
      role="status"
      data-testid="connector-check"
      data-ok={check.ok}
    >
      <Dot tone={check.ok ? 'ok' : 'warn'} />
      <span className="cn-check-txt">
        <b>{checkSummary(check)}</b>
        {check.hint && <span>{check.hint}</span>}
        {check.ok && !!check.tools?.length && (
          <span className="cn-tools">
            {check.tools.slice(0, 12).join(', ')}
            {check.tools.length > 12 ? ` and ${check.tools.length - 12} more` : ''}
          </span>
        )}
      </span>
    </div>
  );
}

/**
 * Add or edit one connector, in three steps: start from a known service or a pasted setup, check the
 * details, test. `taken`: the other connectors' names. Stored values are never shown.
 */
export function ConnectorForm({
  draft,
  editing,
  taken,
  busy,
  onTest,
  onSave,
  onClose,
}: {
  draft: ConnectorDraft;
  /** The name of the connector being edited; absent when adding. */
  editing?: string;
  taken: readonly string[];
  busy: boolean;
  onTest: (d: ConnectorDraft) => Promise<ConnectorCheck>;
  onSave: (d: ConnectorDraft) => void;
  onClose: () => void;
}) {
  const [d, setDraft] = useState(draft);
  const [picked, setPicked] = useState<string | null>(null);
  const [snippet, setSnippet] = useState('');
  const [pasted, setPasted] = useState<'filled' | 'unreadable' | null>(null);
  const [setupNote, setSetupNote] = useState<string | null>(null);
  const [check, setCheck] = useState<ConnectorCheck | 'testing' | null>(null);
  // Any edit makes the last test result say nothing about what is in the form now.
  const setD = (next: ConnectorDraft) => {
    setDraft(next);
    setCheck(null);
  };
  const problem = draftProblem(d, taken);
  const warning = draftWarning(d);
  const web = d.transport !== 'stdio';
  const what = web ? 'header' : 'variable';
  const setRow = (i: number, patch: Partial<SecretRow>) =>
    setD({ ...d, secrets: d.secrets.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const result = useRef<HTMLElement>(null);
  // The result is the last thing in a form that scrolls: bring it into view.
  const show = () => requestAnimationFrame(() => result.current?.scrollIntoView({ block: 'end' }));
  const test = async () => {
    setCheck('testing');
    show();
    setCheck(await onTest(d));
    show();
  };
  const step = (n: number) => (editing ? n - 1 : n);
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
          <span className="xs t3 grow" data-testid="connector-problem">
            {problem}
          </span>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            disabled={!!problem || check === 'testing'}
            onClick={() => void test()}
            data-testid="connector-test"
          >
            Test connection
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
        className="stack gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!problem && !busy) onSave(d);
        }}
      >
        {!editing && (
          <p className="m0 t2 sm">
            A connector is a service your agents can use as a tool: look up docs, fetch designs, open issues.
          </p>
        )}
        {!editing && (
          <section className="cn-step">
            <div className="cn-h">
              <span className="cn-n">1</span>Pick a service, or paste its setup
            </div>
            <div className="cn-presets">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`cn-preset${picked === p.id ? ' on' : ''}`}
                  aria-pressed={picked === p.id}
                  onClick={() => {
                    setPicked(p.id);
                    setPasted(null);
                    setD(p.draft);
                  }}
                  data-testid={`connector-preset-${p.id}`}
                >
                  <b>{p.label}</b>
                  <span>{p.about}</span>
                </button>
              ))}
            </div>
            <Field
              label="Another service"
              help={
                <>
                  Open the service’s docs and look for “MCP”, “Cursor” or “Claude” setup. Copy what it shows
                  (a block that starts with <span className="mono">{'{ "mcpServers"'}</span>, a command such
                  as <span className="mono">npx …</span>, or an address) and paste it here. The form below
                  fills in.
                </>
              }
            >
              <textarea
                className="in kn-ta mono"
                rows={2}
                placeholder="Paste here"
                value={snippet}
                onChange={(e) => {
                  const text = e.currentTarget.value;
                  const next = parseSnippet(text);
                  if (next) {
                    setD(next);
                    setPicked(null);
                  }
                  // Typing by hand is not judged letter by letter; only a paste that cannot be read is.
                  const setup = next ? null : pastedSetup(text);
                  setSetupNote(setup);
                  setPasted(
                    next ? 'filled' : setup ? null : text.length - snippet.length > 8 ? 'unreadable' : null,
                  );
                  setSnippet(next ? '' : text);
                }}
                data-testid="connector-paste"
              />
            </Field>
            {setupNote && (
              <div className="cn-check bad" role="status" data-testid="connector-setup-note">
                <Dot tone="warn" />
                <span className="cn-check-txt">{setupNote}</span>
              </div>
            )}
            {pasted && (
              <span className={`xs ${pasted === 'filled' ? 't2' : 'warn-t'}`} role="status">
                {pasted === 'filled'
                  ? 'Filled in from what you pasted. Check the details below.'
                  : 'That is not a setup this form can read. Fill in the details below by hand.'}
              </span>
            )}
          </section>
        )}
        <section className="cn-step">
          {!editing && (
            <div className="cn-h">
              <span className="cn-n">{step(2)}</span>Check the details
            </div>
          )}
          <Field label="Name" help="Short, without spaces. Agents see the server’s tools under this name.">
            <span className="in">
              <input
                value={d.name}
                onChange={(e) => setD({ ...d, name: e.currentTarget.value })}
                placeholder="for example magic"
                className="grow mono"
                data-testid="connector-name"
              />
            </span>
          </Field>
          <div className="cn-fld">
            <span className="cn-lbl">Where the server runs</span>
            <div className="cn-where" role="radiogroup" aria-label="Where the server runs">
              <ChoiceRow
                on={web}
                // Stored values belong to the old kind (variables or headers): they are not carried over.
                onClick={() =>
                  !web && setD({ ...d, transport: 'http', secrets: d.secrets.filter((r) => !r.kept) })
                }
                label="On the web"
                description="The service gave you an address that starts with https://"
                testId="connector-kind-web"
              />
              <ChoiceRow
                on={!web}
                onClick={() =>
                  web && setD({ ...d, transport: 'stdio', secrets: d.secrets.filter((r) => !r.kept) })
                }
                label="On this computer"
                description="The service gave you a command, such as npx …"
                testId="connector-kind-command"
              />
            </div>
          </div>
          {web ? (
            <>
              <Field
                label="Address"
                help="The full address from the service’s docs. It usually ends in /mcp."
              >
                <span className="in">
                  <input
                    value={d.url}
                    onChange={(e) => setD({ ...d, url: e.currentTarget.value })}
                    placeholder="https://example.com/mcp"
                    className="grow mono"
                    data-testid="connector-url"
                  />
                </span>
              </Field>
              <ChoiceRow
                multi
                on={d.transport === 'sse'}
                onClick={() => setD({ ...d, transport: d.transport === 'sse' ? 'http' : 'sse' })}
                label="Older server (SSE)"
                description="Only if the docs say so, or the address ends in /sse"
                testId="connector-sse"
              />
            </>
          ) : (
            <Field
              label="Command"
              help="The command that runs the server and keeps running, exactly as the docs show it. Not a sign-in or install command."
            >
              <span className="in">
                <input
                  value={d.command}
                  onChange={(e) => setD({ ...d, command: e.currentTarget.value })}
                  placeholder="npx -y some-mcp-server"
                  className="grow mono"
                  data-testid="connector-command"
                />
              </span>
            </Field>
          )}
          {warning && (
            <span className="xs warn-t" role="status" data-testid="connector-warning">
              {warning}
            </span>
          )}
          <div className="cn-fld">
            <span className="cn-lbl">Keys</span>
            <span className="cn-help">
              {web
                ? 'If the service gave you an API key, add it here with the header name from its docs (often x-api-key or Authorization). Leave empty if it needs none, or if it signs you in through the browser.'
                : 'If the server needs an API key, add it here with the variable name from its docs (often API_KEY). Leave empty if it needs none.'}
            </span>
            {d.secrets.map((r, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity but their place
              <div key={i} className="stack gap-1">
                <div className="row gap-1h">
                  <span className="in grow">
                    <input
                      value={r.key}
                      onChange={(e) => setRow(i, { key: e.currentTarget.value, kept: false })}
                      placeholder={web ? 'x-api-key' : 'API_KEY'}
                      aria-label={`Name of ${what} ${i + 1}`}
                      className="grow mono"
                    />
                  </span>
                  <span className="in grow">
                    <input
                      type="password"
                      autoComplete="off"
                      value={r.value}
                      onChange={(e) => setRow(i, { value: e.currentTarget.value })}
                      placeholder={r.kept ? 'Saved. Type to replace it' : (r.label ?? 'Value')}
                      aria-label={r.label ?? `Value of ${what} ${i + 1}`}
                      className="grow mono"
                      data-testid="connector-secret"
                    />
                  </span>
                  <IconButton
                    icon="x"
                    label={`Remove ${what} ${i + 1}`}
                    ghost
                    size="s"
                    onClick={() => setD({ ...d, secrets: d.secrets.filter((_, j) => j !== i) })}
                  />
                </div>
                {r.hint && <span className="cn-help">{r.hint}</span>}
              </div>
            ))}
            <div className="row">
              <button
                type="button"
                className="btn sm ghost"
                onClick={() => setD({ ...d, secrets: [...d.secrets, { key: '', value: '', kept: false }] })}
              >
                <Icon name="plus" size="s" />
                Add a key
              </button>
            </div>
            <span className="cn-help">
              Keys stay on this computer. They are handed only to the agents’ own programs and are never shown
              again here or sent to a paired phone.
            </span>
          </div>
        </section>
        <section className="cn-step" ref={result}>
          <div className="cn-h">{!editing && <span className="cn-n">{step(3)}</span>}Test it</div>
          {check ? (
            <CheckResult check={check} />
          ) : (
            <span className="cn-help">
              “Test connection” connects the way an agent would and shows the tools it gets. Nothing is saved
              by testing.
            </span>
          )}
        </section>
      </form>
    </Modal>
  );
}
