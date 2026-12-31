import {
  APP_NAME,
  type InstalledPlugin,
  type ParsedParams,
  type PluginManifest,
  pluginSetup,
} from '@aieditor/shared';
import { useEffect, useState } from 'react';
import { latest } from '../../api/latest.ts';
import { Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import { StatusNote } from '../../design/StatusNote.tsx';
import { CheckResult } from '../../domains/connectors/ConnectorForm.tsx';
import type { CheckState, usePluginActions } from '../../domains/connectors/data.ts';
import { canSaveConnector } from '../../domains/connectors/health.ts';
import { editorText, type PluginReview, parsePlugin } from '../../domains/connectors/plugins.ts';
import { TextArea } from '../../domains/TextArea.tsx';
import { useApp } from '../../state/app.tsx';

export function PluginBuilder({
  base,
  installed,
  onReview,
  onClose,
}: {
  base: PluginManifest;
  installed?: InstalledPlugin;
  onReview: (review: PluginReview) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(() => editorText(base));
  const [problem, setProblem] = useState('');
  const change = (value: string) => {
    setProblem('');
    setText(value);
  };
  const review = () => {
    const result = parsePlugin(text, base, installed);
    if (typeof result === 'string') setProblem(result);
    else onReview(result);
  };
  return (
    <Modal
      title={installed ? 'Edit or paste an update' : `Create a ${APP_NAME} plugin`}
      origin={null}
      glyph="layers"
      size="xl"
      className="cn-dialog"
      closeButton
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={() => change(editorText(base))}>
            Reset template
          </button>
          <span className="sp" />
          <button type="button" className="btn pri" onClick={review}>
            Review {installed ? 'update' : 'plugin'} <Icon name="right" size="s" />
          </button>
        </>
      }
    >
      <div className="stack gap-3">
        <p className="m0">
          {installed ? 'Keep the ID and increase the version.' : 'Edit the template or paste a manifest.'} Use
          an empty mcpServers array or one HTTP server with a name, HTTPS url and optional credential name
          (Authorization or X-API-Key). Enter the value separately during setup.
        </p>
        <label className="cn-fld">
          <span className="cn-lbl">{APP_NAME.toLowerCase()}-plugin.json</span>
          <TextArea
            code
            className="in ta mono sm"
            rows={14}
            spellCheck={false}
            value={text}
            onChange={(e) => change(e.currentTarget.value)}
          />
        </label>
        {!!base.skills.length && (
          <span className="sm t2">
            Keeping {base.skills.length} bundled {base.skills.length === 1 ? 'skill' : 'skills'} outside this
            editor. Include the skills field to replace them.
          </span>
        )}
        {problem && (
          <StatusNote title="Check the manifest" tone="error">
            {problem}
          </StatusNote>
        )}
      </div>
    </Modal>
  );
}

export type Setup = ParsedParams<'plugins.save'>;
export function ServerSetup({
  review,
  onBack,
  onClose,
  busy,
  test,
  save,
}: {
  review: PluginReview;
  onBack: () => void;
  onClose: () => void;
  busy: boolean;
  test: ReturnType<typeof usePluginActions>['test'];
  save: (setup: Setup) => void;
}) {
  const { conn } = useApp();
  const [credential, setCredential] = useState('');
  const [check, setCheck] = useState<CheckState>();
  const [gate] = useState(latest);
  useEffect(() => {
    if (conn !== 'open') setCheck(undefined);
    return () => gate.cancel();
  }, [conn, gate]);
  const { manifest, installed } = review;
  const server = manifest.mcpServers[0];
  if (!server) return null;
  const setup = { manifest, revision: installed?.revision, ...(server.credential ? { credential } : {}) };
  const run = async () => {
    const current = gate.begin();
    setCheck('testing');
    const result = await test(setup);
    if (current()) setCheck(result);
  };
  const testing = check === 'testing';
  const ready = check && check !== 'testing' && canSaveConnector(check, true, !!server.credential);
  const valid = pluginSetup.safeParse(setup).success;
  const action =
    review.source === 'Installed' ? 'Save credential' : installed ? 'Update plugin' : 'Install plugin';
  return (
    <Modal
      title="Connect plugin server"
      origin={null}
      size="l"
      glyph="link"
      className="cn-dialog"
      closeButton={!busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onBack}>
            Back
          </button>
          <span className="sp" />
          <button
            type="button"
            className="btn"
            disabled={!valid || busy || testing || conn !== 'open'}
            aria-busy={testing}
            onClick={() => void run()}
          >
            {testing ? 'Testing…' : check ? 'Test again' : 'Test connection'}
          </button>
          <button
            type="button"
            className="btn pri"
            disabled={busy || !ready || conn !== 'open'}
            aria-busy={busy}
            onClick={() => save(setup)}
          >
            {busy ? 'Saving…' : action}
          </button>
        </>
      }
    >
      <div className="stack gap-3 cn-address">
        <b>
          {manifest.name} · {server.name}
        </b>
        <span className="mono sm">{server.url}</span>
        {server.credential && (
          <label className="cn-fld">
            <span className="cn-lbl">{server.credential}</span>
            <input
              className="in"
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              placeholder={server.credential === 'Authorization' ? 'Bearer <token>' : 'API key'}
              value={credential}
              disabled={busy}
              onChange={(e) => {
                gate.cancel();
                setCheck(undefined);
                setCredential(e.currentTarget.value);
              }}
            />
            <span className="cn-help">
              Enter the full header value. {APP_NAME} sends it to the address above for testing and saves it
              locally on confirmation. Agents receive it at startup.
            </span>
            {!!credential && !valid && (
              <span className="warn-t sm">Use a literal, single-line header value.</span>
            )}
          </label>
        )}
        {check && <CheckResult check={check} />}
        {ready && !check.ok && <span className="sm t2">Sign in through the agent after installing.</span>}
      </div>
    </Modal>
  );
}
