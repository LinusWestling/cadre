import { APP_NAME, type InstalledPlugin, newerPluginVersion } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { Icon } from '../../design/Icon.tsx';
import { SettingsGroup } from '../../design/layout.tsx';
import { ConfirmModal, Modal } from '../../design/Modal.tsx';
import { StatusNote } from '../../design/StatusNote.tsx';
import { CheckResult } from '../../domains/connectors/ConnectorForm.tsx';
import { type CheckState, usePluginActions } from '../../domains/connectors/data.ts';
import {
  forkPlugin,
  matchesReleaseKit,
  type PluginReview,
  pluginChanges,
  pluginTemplate,
} from '../../domains/connectors/plugins.ts';
import { useApp } from '../../state/app.tsx';
import { PluginBuilder, ServerSetup, type Setup } from './PluginForms.tsx';

export function PluginDialog({
  initial,
  plugins,
  check,
  onTest,
  onPreview,
  onClose,
  onDone,
}: {
  initial?: PluginReview;
  plugins: InstalledPlugin[] | undefined;
  check?: CheckState;
  onTest: (name: string) => void;
  onPreview: (review: PluginReview) => void;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [review, setReview] = useState<PluginReview>(
    initial ?? { source: 'Manifest', manifest: pluginTemplate },
  );
  const [step, setStep] = useState<'editor' | 'review' | 'setup' | 'remove'>(initial ? 'review' : 'editor');
  const { manifest: m, installed, source } = review;
  const details = source === 'Installed';
  const updating = !details && !!installed;
  const server = m.mcpServers[0];
  const { busy, save, test, remove } = usePluginActions();
  const { toast, conn } = useApp();
  const [copy, copying] = useAction(async () => {
    await navigator.clipboard.writeText(JSON.stringify(m, null, 2));
    toast(`Copied ${APP_NAME.toLowerCase()}-plugin.json without credentials.`);
  });
  const close = () => {
    if (!busy) onClose();
  };
  const back = () => setStep('review');
  const current = plugins?.find((p) => p.manifest.id === m.id);
  const conflict = plugins && current?.revision !== installed?.revision;
  const candidate =
    !installed && current && newerPluginVersion(m.version, current.manifest.version) ? current : undefined;
  const commit = async (setup: Setup) => {
    if (await save(setup))
      onDone(m.name + (details ? ' credential saved.' : updating ? ' updated.' : ' installed.'));
  };
  if (step === 'editor')
    return (
      <PluginBuilder
        base={m}
        installed={installed}
        onReview={(next) => {
          setReview(next);
          back();
        }}
        onClose={close}
      />
    );
  if (conflict && !busy)
    return (
      <Modal title="Check installed plugins" glyph="layers" origin={null} onClose={close} closeButton>
        <StatusNote
          title={installed ? 'This plugin changed during review.' : 'This ID is already installed.'}
          tone="warn"
        >
          {installed
            ? 'Reopen its details to review the latest version.'
            : candidate
              ? 'Review the differences before replacing the installed version.'
              : 'Open the installed plugin and choose Edit or update, or change the ID.'}
        </StatusNote>
        {candidate && (
          <button
            type="button"
            className="btn pri mt-2"
            onClick={() => setReview({ ...review, installed: candidate })}
          >
            Review update
          </button>
        )}
        {!installed && (
          <button type="button" className="btn mt-2" onClick={() => setStep('editor')}>
            Edit manifest
          </button>
        )}
      </Modal>
    );
  if (step === 'remove' && installed)
    return (
      <ConfirmModal
        title="Remove plugin?"
        glyph="trash"
        glyphTone="bad"
        danger
        busy={busy}
        confirmLabel="Remove"
        onCancel={back}
        body={
          <span className="cn-address">
            Remove {m.name} {m.version}
            {server
              ? ' and the ' +
                server.name +
                ' server' +
                (server.credential ? ' with its saved credential' : '')
              : ''}
            ? New sessions lose its guidance and {m.skills.length} bundled{' '}
            {m.skills.length === 1 ? 'skill' : 'skills'}. Existing chats and provider settings stay unchanged.
          </span>
        }
        onConfirm={async () => {
          if (await remove({ id: m.id, revision: installed.revision })) onDone(`${m.name} removed.`);
        }}
      />
    );
  if (step === 'setup')
    return (
      <ServerSetup review={review} busy={busy} test={test} save={commit} onBack={back} onClose={close} />
    );
  const disabled = busy || !plugins || conn !== 'open';
  return (
    <Modal
      title={details ? 'Plugin details' : updating ? 'Review update' : 'Review plugin'}
      size="xl"
      glyph="layers"
      origin={null}
      className="cn-dialog"
      onClose={close}
      closeButton={!busy}
      footer={
        details ? (
          <>
            <button
              type="button"
              className="btn danger"
              disabled={disabled}
              onClick={() => setStep('remove')}
            >
              Remove
            </button>
            <span className="sp" />
            <button
              type="button"
              className="btn"
              onClick={() => {
                setReview({ source: 'Manifest', manifest: forkPlugin(m) });
                setStep('editor');
              }}
            >
              Use as template
            </button>
            <button type="button" className="btn pri" onClick={() => setStep('editor')}>
              Edit or update
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn" disabled={busy} onClick={() => setStep('editor')}>
              Edit manifest
            </button>
            <span className="sp" />
            <button
              type="button"
              className="btn pri"
              disabled={disabled}
              aria-busy={busy}
              onClick={() =>
                server ? setStep('setup') : void commit({ manifest: m, revision: installed?.revision })
              }
            >
              {busy ? 'Saving…' : server ? 'Set up plugin' : updating ? 'Update plugin' : 'Install plugin'}
            </button>
          </>
        )
      }
    >
      <div className="stack gap-3 cn-address">
        <div className="stack gap-1">
          <b>
            {m.name} · {m.version}
          </b>
          <span className="sm t2">
            {details ? (matchesReleaseKit(m) ? `Matches ${APP_NAME} catalog` : 'Installed manifest') : source}{' '}
            · {m.id}
          </span>
          <p className="m0">{m.description}</p>
        </div>
        {updating && (
          <StatusNote title={`Version ${installed.manifest.version} → ${m.version}`}>
            {pluginChanges(installed.manifest, m).map((change) => (
              <div key={change}>{change}</div>
            ))}
            {installed.manifest.mcpServers[0]?.credential && (
              <div>The previous credential will be removed.</div>
            )}
          </StatusNote>
        )}
        <SettingsGroup title="Package contents">
          <div className="settings-row">
            <span className="t2">Publisher</span>
            <span>{m.author}</span>
          </div>
          {server && (
            <div className="settings-row">
              <span className="t2">MCP server</span>
              <span className="stack min0">
                {server.name} · HTTP<span className="sm mono">{server.url}</span>
              </span>
            </div>
          )}
          {server?.credential && (
            <div className="settings-row">
              <span className="t2">Credential</span>
              <span>
                {server.credential} · {details ? 'Stored locally' : 'Required'}
              </span>
            </div>
          )}
          <div className="settings-row">
            <span className="t2">Requires</span>
            <span>{m.requires.join(' · ') || 'No prerequisites declared'}</span>
          </div>
          {m.instructions && (
            <div className="settings-block stack gap-1">
              <span className="t2">Instructions</span>
              <span className="sm pre-wrap">{m.instructions}</span>
            </div>
          )}
          {!!m.skills.length && (
            <div className="settings-row">
              <span>
                {m.skills.length} bundled {m.skills.length === 1 ? 'skill' : 'skills'}
              </span>
              <button type="button" className="btn sm" disabled={busy} onClick={() => onPreview(review)}>
                Skills &amp; guidance <Icon name="right" size="s" />
              </button>
            </div>
          )}
        </SettingsGroup>
        {details && server && (
          <>
            {check && <CheckResult check={check} />}
            <div className="row gap-2 wrap">
              <button
                type="button"
                className="btn sm"
                disabled={disabled || check === 'testing'}
                aria-busy={check === 'testing'}
                onClick={() => onTest(server.name)}
              >
                {check === 'testing' ? 'Testing…' : 'Test connection'}
              </button>
              {server.credential && (
                <button type="button" className="btn sm" disabled={disabled} onClick={() => setStep('setup')}>
                  Replace credential
                </button>
              )}
            </div>
          </>
        )}
        {!details && (
          <StatusNote title="Review this source" tone="warn">
            Only install plugins you trust. Publisher names are self-reported.{' '}
            {server && 'Compatible agents receive the server on launch. '}
            {(m.skills.length > 0 || m.instructions) &&
              `${APP_NAME} sends bundled guidance with the first regular prompt.`}
          </StatusNote>
        )}
        <div className="row wrap gap-2">
          <button
            type="button"
            className="btn sm ghost"
            disabled={copying || busy}
            aria-busy={copying}
            onClick={() => void copy()}
          >
            <Icon name="copy" size="s" />
            {copying ? 'Copying…' : `Copy ${APP_NAME.toLowerCase()}-plugin.json`}
          </button>
        </div>
      </div>
    </Modal>
  );
}
