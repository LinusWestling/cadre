import { type AgentBackendInfo, PROVIDERS } from '@aieditor/shared';
import { useState } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { useApp } from '../../state/app.tsx';
import {
  connectHint,
  connectState,
  INSTALL_ARGV,
  INSTALL_BACKEND,
  installScope,
  loginCommandFor,
} from './connectLogic.ts';
import type { useConnect } from './useConnect.ts';

export {
  BACKEND_NAME,
  checkSummary,
  connectHint,
  connectState,
  INSTALL,
  INSTALL_ARGV,
  INSTALL_BACKEND,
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
}: {
  info: AgentBackendInfo | undefined;
  connect: ReturnType<typeof useConnect>;
  /** Hide the shared Re-check action when the surrounding view already provides it. */
  compact?: boolean;
}) {
  const { api, repo } = useApp();
  const [confirmInstall, setConfirmInstall] = useState(false);
  const state = connectState(info);
  const wait = info && connect.wait?.backend === info.backend ? connect.wait : null;
  const blocked = !!connect.wait && !connect.wait.error && !connect.wait.stalled;
  const label = info ? PROVIDERS[info.provider].label : '';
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
        (wait && !wait.stalled && !wait.error ? (
          waitingButton('Installing…')
        ) : INSTALL_ARGV[info.backend] && api.role === 'desktop' ? (
          <button
            type="button"
            className="btn sm pri"
            title={`Runs ${INSTALL_BACKEND[info.backend]} in the terminal`}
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
            title={INSTALL_BACKEND[info.backend]}
            onClick={() => connect.install(info)}
          >
            <Icon name="copy" size="s" />
            {INSTALL_ARGV[info.backend] ? 'Copy install command' : 'Download'}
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
            className="btn sm pri"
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
      {wait?.error && info && (
        <button
          type="button"
          className="btn sm ghost"
          onClick={() =>
            connect.copy(
              wait.kind === 'install'
                ? INSTALL_BACKEND[info.backend]
                : (loginCommandFor(info)?.join(' ') ?? ''),
              'Command',
            )
          }
        >
          Copy command
        </button>
      )}
      {confirmInstall && info && (
        <ConfirmModal
          title={`Install ${label}?`}
          glyph="download"
          body={
            <div className="stack gap-2">
              <span>{installScope(info.backend)}</span>
              <code className="mono sm">{INSTALL_BACKEND[info.backend]}</code>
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
