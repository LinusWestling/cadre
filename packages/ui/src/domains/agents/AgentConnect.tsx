import { type AgentBackendInfo, PROVIDERS } from '@aieditor/shared';
import { useState } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { useApp } from '../../state/app.tsx';
import { connectHint, connectState, installerFor, loginCommandFor } from './connectLogic.ts';
import type { useConnect } from './useConnect.ts';

export {
  BACKEND_NAME,
  checkSummary,
  connectHint,
  connectState,
  loginCommandFor,
  STALL_MS,
  statusText,
} from './connectLogic.ts';
export { useConnect } from './useConnect.ts';

/** The hint line under a backend's row while its install or sign-in runs; nothing otherwise. */
export function ConnectHint({
  info,
  connect,
}: {
  info: AgentBackendInfo | undefined;
  connect: ReturnType<typeof useConnect>;
}) {
  const wait = connect.wait;
  if (!info || wait?.backend !== info.backend) return null;
  return (
    <div
      className={`t2 xs row gap-1${wait.stalled || wait.error ? ' warn-t' : ''}`}
      role="status"
      data-testid="connect-hint"
    >
      {!wait.stalled && !wait.error && <span className="dot run" />}
      {(wait.stalled || wait.error) && <Icon name="warn" size="s" />}
      {wait.error ?? connectHint(wait, PROVIDERS[info.provider].label)}
    </div>
  );
}

/** The buttons for one backend, by state. */
export function ConnectButtons({
  info,
  connect,
  compact,
  quiet,
}: {
  info: AgentBackendInfo | undefined;
  connect: ReturnType<typeof useConnect>;
  /** Hide the shared Re-check action when the surrounding view already provides it. */
  compact?: boolean;
  /** One of several in a list: no accent on the button. */
  quiet?: boolean;
}) {
  const { api, repo } = useApp();
  const [confirmInstall, setConfirmInstall] = useState(false);
  const state = connectState(info);
  const installer = info && installerFor(info.backend, api.app?.platform);
  const wait = info && connect.wait?.backend === info.backend ? connect.wait : null;
  const blocked = !!connect.wait && !connect.wait.error && !connect.wait.stalled;
  const label = info ? PROVIDERS[info.provider].label : '';
  const main = `btn sm${quiet ? '' : ' pri'}`;
  const waitingButton = (text: string) => (
    <button type="button" className="btn sm" disabled aria-busy="true">
      <span className="dot run" />
      {text}
    </button>
  );
  return (
    <span className="row" style={{ gap: 4, flexShrink: 0 }}>
      {state === 'missing' &&
        info &&
        installer &&
        (wait && !wait.stalled && !wait.error ? (
          waitingButton('Installing…')
        ) : installer.argv && api.role === 'desktop' ? (
          <button
            type="button"
            className={main}
            title={`Runs ${installer.line} in the terminal`}
            disabled={blocked}
            onClick={() => setConfirmInstall(true)}
            data-testid="connect-install"
          >
            <Icon name={wait ? 'refresh' : 'download'} size="s" />
            {wait ? 'Try again' : 'Install'}
          </button>
        ) : (
          <button
            type="button"
            className="btn sm"
            title={installer.line}
            onClick={() => connect.install(info)}
          >
            <Icon name="copy" size="s" />
            {installer.argv ? 'Copy install command' : 'Download'}
          </button>
        ))}
      {(state === 'signed-out' || state === 'expired' || state === 'unknown') &&
        info &&
        loginCommandFor(info) &&
        api.role === 'desktop' &&
        (wait && !wait.stalled && !wait.error ? (
          waitingButton('Waiting for sign-in…')
        ) : (
          <button
            type="button"
            className={main}
            title={`Runs ${loginCommandFor(info)?.join(' ')} in the terminal and opens your browser`}
            disabled={blocked}
            onClick={() => connect.signIn(info)}
            data-testid="connect-sign-in"
          >
            {wait ? 'Try again' : 'Sign in'}
          </button>
        ))}
      {wait && !wait.error && (
        <button type="button" className="btn sm ghost" onClick={() => void connect.stopWaiting()}>
          {wait.kind === 'install' ? 'Stop command' : 'Cancel sign-in'}
        </button>
      )}
      {!compact && (
        <button
          type="button"
          className="btn sm ghost"
          disabled={connect.checking}
          title="Check all agents again"
          aria-label="Re-check all agents"
          aria-busy={connect.checking}
          onClick={() => void connect.check()}
          data-testid="connect-recheck"
        >
          {connect.checking ? <span className="dot run" /> : <Icon name="refresh" size="s" />}
          {connect.checking ? 'Checking…' : 'Re-check all'}
        </button>
      )}
      {wait?.error && info && installer && (
        <button
          type="button"
          className="btn sm ghost"
          onClick={() =>
            connect.copy(
              wait.kind === 'install' ? installer.line : (loginCommandFor(info)?.join(' ') ?? ''),
              'Command',
            )
          }
        >
          Copy command
        </button>
      )}
      {confirmInstall && info && installer && (
        <ConfirmModal
          title={`Install ${label}?`}
          glyph="download"
          body={
            <div className="stack gap-2">
              <span>{installer.scope}</span>
              <code className="mono sm">{installer.line}</code>
              <span className="t2 sm">
                Working directory <code>{repo?.path ?? 'Open a project first'}</code>
              </span>
              <span className="t2 sm">
                It usually takes under a minute.
                {loginCommandFor(info)
                  ? ` Then you sign in to ${label} with your browser; nothing opens until you click Sign in.`
                  : ''}
              </span>
            </div>
          }
          confirmLabel="Install"
          onCancel={() => setConfirmInstall(false)}
          onConfirm={() => {
            setConfirmInstall(false);
            connect.install(info);
          }}
          testId="connect-install-confirm"
          confirmTestId="connect-install-go"
        />
      )}
    </span>
  );
}
