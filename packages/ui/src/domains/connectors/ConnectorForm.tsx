import { type ReactNode, useId, useState } from 'react';
import { IconButton } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import type { Origin } from '../../design/motion.ts';
import { TextArea } from '../TextArea.tsx';
import './connectors.css';
import { canSaveConnector } from './health.ts';
import {
  type ConnectorDraft,
  connectorKind,
  draftProblem,
  draftWarning,
  pastedSetup,
  readSetup,
  type SecretRow,
} from './logic.ts';
import { SetupFailure, SetupFooter } from './SetupParts.tsx';
import { type SaveDraft, type TestDraft, useTestedSave } from './useTestedSave.ts';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the child passed in
    <label className="cn-fld">
      <span className="cn-lbl">{label}</span>
      {children}
    </label>
  );
}

/** Add, review or change one server. The save button tests it first. */
export function ConnectorForm({
  title,
  draft,
  note,
  validate,
  origin = null,
  saveLabel = 'Connect',
  taken,
  lead,
  onTest,
  onSave,
  onClose,
}: {
  title: string;
  draft: ConnectorDraft;
  note?: string | undefined;
  validate?: (draft: ConnectorDraft) => string | null;
  origin?: Origin | null;
  saveLabel?: string;
  taken: readonly string[];
  /** Another way out, at the start of the footer. */
  lead?: ReactNode;
  onTest: TestDraft;
  onSave: SaveDraft;
  onClose: () => void;
}) {
  const formId = useId();
  const [text, setText] = useState(draft.transport === 'stdio' ? draft.command : draft.url);
  const [d, setDraft] = useState(draft);
  // The name follows the address until the user writes one.
  const [named, setNamed] = useState(!!draft.name);
  const setup = useTestedSave(onTest, onSave);
  const setD = (next: ConnectorDraft) => {
    setup.edited();
    setDraft(next);
  };
  const filled = !!(d.url || d.command);
  const web = d.transport !== 'stdio';
  const problem = filled
    ? (draftProblem(d, taken) ?? validate?.(d))
    : text.trim()
      ? (pastedSetup(text) ?? 'Enter an address, a command or a config.')
      : null;
  const warning = draftWarning(d);
  const setRow = (i: number, patch: Partial<SecretRow>) =>
    setD({ ...d, secrets: d.secrets.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const saving = setup.phase === 'saving';
  const signIn = !!setup.check && !setup.check.ok && canSaveConnector(setup.check, web, !!d.secrets.length);
  const close = () => {
    if (!saving) onClose();
  };
  return (
    <Modal
      title={title}
      origin={origin}
      className="cn-dialog"
      onClose={close}
      testId="connector-form"
      footer={
        <SetupFooter
          form={formId}
          label={saveLabel}
          setup={setup}
          signIn={signIn}
          disabled={!filled || !!problem}
          lead={lead}
          onClose={close}
        />
      }
    >
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          if (filled && !problem && setup.phase === 'idle') void setup.submit(d);
        }}
      >
        <fieldset className="cn-fields stack gap-3" disabled={saving}>
          {note && <p className="m0 sm t2">{note}</p>}
          <Field label="Address, command or config">
            <TextArea
              code
              rows={3}
              spellCheck={false}
              value={text}
              onChange={(e) => {
                const next = readSetup(e.currentTarget.value, d, draft, named);
                setText(next.text);
                setD(next.draft);
              }}
              placeholder="https://example.com/mcp"
              className="in kn-ta mono"
              data-testid="connector-setup"
            />
          </Field>
          {filled && (
            <span className="sm t2" data-testid="connector-kind">
              {connectorKind(d)}
              {!web && '. Only use commands you trust.'}
            </span>
          )}
          {warning && (
            <span className="xs warn-t" role="status" data-testid="connector-warning">
              {warning}
            </span>
          )}
          <Field label="Name">
            <span className="in">
              <input
                value={d.name}
                onChange={(e) => {
                  setNamed(true);
                  setD({ ...d, name: e.currentTarget.value });
                }}
                maxLength={64}
                className="grow"
                data-testid="connector-name"
              />
            </span>
          </Field>
          {d.secrets.map((r, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity but their place
            <div key={i} className="row gap-1h">
              <span className="in cn-key">
                <input
                  value={r.key}
                  onChange={(e) => setRow(i, { key: e.currentTarget.value, kept: false, prefix: '' })}
                  placeholder={web ? 'Authorization' : 'API_KEY'}
                  aria-label={`Name of key ${i + 1}`}
                  className="grow"
                />
              </span>
              <span className="in grow">
                <input
                  type="password"
                  autoComplete="off"
                  value={r.value}
                  onChange={(e) => setRow(i, { value: e.currentTarget.value })}
                  placeholder={r.kept ? 'Saved' : 'Value'}
                  aria-label={`Value of key ${i + 1}`}
                  className="grow"
                  data-testid="connector-secret"
                />
              </span>
              <IconButton
                icon="x"
                label={`Remove key ${i + 1}`}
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
              Key
            </button>
          </div>
          {problem && (
            <span className="sm t2" role="status" data-testid="connector-problem">
              {problem}
            </span>
          )}
          <SetupFailure check={setup.check} saveFailed={setup.saveFailed} />
        </fieldset>
      </form>
    </Modal>
  );
}
