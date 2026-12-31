import type { ConnectorCheck } from '@aieditor/shared';
import { type ReactNode, useId, useRef, useState } from 'react';
import { ChoiceRow, IconButton, Segmented } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Disclosure } from '../../design/layout.tsx';
import { Modal } from '../../design/Modal.tsx';
import type { Origin } from '../../design/motion.ts';
import { TextArea } from '../TextArea.tsx';
import './connectors.css';
import { ConnectorPaste } from './ConnectorPaste.tsx';
import { canSaveConnector } from './health.ts';
import { type ConnectorDraft, checkSummary, draftProblem, draftWarning, type SecretRow } from './logic.ts';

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
      <div className="cn-check-txt">
        <b>{checkSummary(check)}</b>
        {check.hint && <span>{check.hint}</span>}
        {check.ok && !!check.tools?.length && <ToolList tools={check.tools} />}
      </div>
    </div>
  );
}

function ToolList({ tools }: { tools: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Disclosure label="Available tools" meta={tools.length} open={open} onToggle={() => setOpen(!open)}>
      <ul className="cn-tool-list mono">
        {[...new Set(tools)].map((tool) => (
          <li key={tool}>{tool}</li>
        ))}
      </ul>
    </Disclosure>
  );
}

export function ConnectorForm({
  draft,
  source,
  reviewNote,
  pasteActions,
  validate,
  origin = null,
  editing,
  taken,
  busy,
  onTest,
  onSave,
  onClose,
}: {
  draft: ConnectorDraft;
  source?: string;
  reviewNote?: string;
  pasteActions?: ReactNode;
  validate?: (draft: ConnectorDraft) => string | null;
  origin?: Origin | null;
  /** The name of the connector being edited; absent when adding. */
  editing?: string;
  taken: readonly string[];
  busy: boolean;
  onTest: (d: ConnectorDraft) => Promise<ConnectorCheck>;
  onSave: (d: ConnectorDraft, check: ConnectorCheck) => Promise<boolean | undefined>;
  onClose: () => void;
}) {
  const formId = useId();
  const [d, setDraft] = useState(draft);
  const [starting, setStarting] = useState(!editing && !source);
  const [saveFailed, setSaveFailed] = useState(false);
  const [snippet, setSnippet] = useState('');
  const [keys, setKeys] = useState(draft.secrets.length > 0);
  const generation = useRef(0);
  const [check, setCheck] = useState<ConnectorCheck | 'testing' | null>(null);
  // Any edit makes the last test result say nothing about what is in the form now.
  const setD = (next: ConnectorDraft) => {
    generation.current++;
    setDraft(next);
    setCheck(null);
    setSaveFailed(false);
  };
  const problem = draftProblem(d, taken) ?? validate?.(d);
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
    const current = ++generation.current;
    const outcome = await onTest(d);
    if (current === generation.current) {
      setCheck(outcome);
      show();
    }
  };
  const review = (next: ConnectorDraft) => {
    setD(next);
    setKeys(next.secrets.length > 0);
    setStarting(false);
  };
  const locked = busy || check === 'testing';
  const saveable =
    check && check !== 'testing' && canSaveConnector(check, web, !!d.secrets.length) ? check : undefined;
  const needsSignIn = saveable && !saveable.ok;
  const close = () => {
    if (!busy) onClose();
  };
  if (starting) {
    return (
      <ConnectorPaste
        draft={draft}
        origin={origin}
        snippet={snippet}
        setSnippet={setSnippet}
        review={review}
        close={close}
        actions={pasteActions}
      />
    );
  }
  return (
    <Modal
      title={editing ? `Edit ${editing}` : 'Review setup'}
      origin={origin}
      className="cn-dialog"
      glyph="link"
      glyphTone="accent"
      size="l"
      onClose={close}
      testId="connector-form"
      closeButton={!busy}
      footer={
        <>
          {editing || source ? (
            <button type="button" className="btn" disabled={busy} onClick={close}>
              Cancel
            </button>
          ) : (
            <button type="button" className="btn" disabled={locked} onClick={() => setStarting(true)}>
              Back
            </button>
          )}
          <span className="sp" />
          <button
            type="button"
            className="btn"
            disabled={!!problem || locked}
            onClick={() => void test()}
            data-testid="connector-test"
          >
            {check === 'testing' ? 'Testing…' : check && !check.ok ? 'Retry test' : 'Test connection'}
          </button>
          <button
            type="submit"
            form={formId}
            className="btn pri"
            disabled={locked || !!problem || !saveable}
            data-testid="connector-save"
          >
            {busy
              ? 'Saving…'
              : saveFailed
                ? 'Retry save'
                : needsSignIn
                  ? 'Save for agent sign-in'
                  : 'Save connection'}
          </button>
        </>
      }
    >
      <form
        id={formId}
        className="stack gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!problem && !locked && saveable) {
            setSaveFailed(false);
            void onSave(d, saveable).then((saved) => {
              if (!saved) setSaveFailed(true);
            });
          }
        }}
      >
        <fieldset className="cn-fields stack gap-3" disabled={busy}>
          <div className="row gap-2">
            <Icon name="link" />
            <div className="stack">
              <b>{d.name || 'Custom MCP server'}</b>
              <span className="sm t2">{source ?? 'Manual setup'} · Available in new sessions</span>
            </div>
          </div>
          {reviewNote && <p className="m0 sm t2">{reviewNote}</p>}
          {!d.enabled && !editing && <p className="m0 sm t2">This server will be saved turned off.</p>}
          <Field label="Connector name" help="Use letters, numbers, hyphens or underscores.">
            <span className="in">
              <input
                value={d.name}
                onChange={(e) => setD({ ...d, name: e.currentTarget.value })}
                placeholder="Choose a short name"
                maxLength={64}
                className="grow mono"
                data-testid="connector-name"
              />
            </span>
          </Field>
          <div className="cn-fld">
            <span className="cn-lbl">Where does the server run?</span>
            <Segmented
              ariaLabel="Where the server runs"
              className="cn-where"
              value={web ? 'http' : 'stdio'}
              options={[
                { value: 'http', label: 'Remote', testid: 'connector-kind-web' },
                { value: 'stdio', label: 'On this computer', testid: 'connector-kind-command' },
              ]}
              onChange={(transport) => {
                if ((transport === 'http') !== web) setD({ ...d, transport, secrets: [] });
              }}
            />
          </div>
          {web ? (
            <>
              <Field label="Server URL">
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
            <Field label="Command">
              <TextArea
                code
                rows={2}
                spellCheck={false}
                value={d.command}
                onChange={(e) => setD({ ...d, command: e.currentTarget.value })}
                placeholder="npx -y some-mcp-server"
                className="in kn-ta mono"
                data-testid="connector-command"
              />
            </Field>
          )}
          {warning && (
            <span className="xs warn-t" role="status" data-testid="connector-warning">
              {warning}
            </span>
          )}
          <Disclosure
            label="Authentication and keys"
            meta={d.secrets.length || 'Optional'}
            open={keys}
            onToggle={() => setKeys(!keys)}
          >
            <div className="stack gap-2">
              <span className="cn-help">
                {web && d.secrets[0]?.prefix
                  ? `Paste the token. The ${d.secrets[0].prefix.trim()} prefix is added automatically.`
                  : web
                    ? 'Enter the HTTP header and its full value, including any required prefix such as Bearer.'
                    : 'Enter the environment variables required by the server.'}
              </span>
              {d.secrets.map((r, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity but their place
                <div key={i} className="stack gap-1">
                  <div className="row gap-1h">
                    <span className="in grow">
                      <input
                        value={r.key}
                        onChange={(e) => setRow(i, { key: e.currentTarget.value, kept: false, prefix: '' })}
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
                        placeholder={r.kept ? 'Saved. Type to replace it' : 'Value'}
                        aria-label={`Value of ${what} ${i + 1}`}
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
              <span className="cn-help">Keys are stored on this computer and kept out of chat.</span>
            </div>
          </Disclosure>
          {!web && (
            <span className="sm t2">
              Testing this connector runs the command on this computer. Only use commands you trust.
            </span>
          )}
        </fieldset>
        {needsSignIn && (
          <p className="m0 sm t2">
            If this service uses OAuth, save the setup and sign in from a new agent session using your agent’s
            MCP sign-in flow. The connection is still unverified.
          </p>
        )}
        {saveFailed && (
          <div className="cn-check bad" role="alert">
            Couldn’t save the connection. Your setup is still here. Try saving again.
          </div>
        )}
        <section ref={result}>
          {problem && (d.name || d.url || d.command || d.secrets.length > 0) ? (
            <span className="xs t2" role="status" data-testid="connector-problem">
              {problem}
            </span>
          ) : check ? (
            <CheckResult check={check} />
          ) : null}
        </section>
      </form>
    </Modal>
  );
}
