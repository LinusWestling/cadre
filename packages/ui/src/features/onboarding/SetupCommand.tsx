import { useState } from 'react';
import { useNow } from '../../design/hooks/useNow.ts';
import { Icon } from '../../design/Icon.tsx';
import { StatusNote } from '../../design/StatusNote.tsx';
import { type ConnectWait, commandTail, connectHint } from '../../domains/agents/connectLogic.ts';
import { useApp } from '../../state/app.tsx';
import { showTerminal } from '../../state/terminalLink.ts';

export function SetupCommand({
  wait,
  label,
  command,
  needsNpm,
  onStop,
  onCopy,
}: {
  wait: ConnectWait;
  label: string;
  command: string | undefined;
  needsNpm: boolean;
  onStop: () => void;
  onCopy: (command: string) => void;
}) {
  const now = useNow(1000, !!wait.started && !wait.error);
  const [copied, setCopied] = useState(false);
  const { repo } = useApp();
  // The drawer lists only the open project's terminals: one started in another project cannot be shown there.
  const terminalId = !wait.repoId || wait.repoId === repo?.id ? wait.terminalId : undefined;
  const install = wait.kind === 'install';
  const title =
    wait.error ??
    (wait.stopping
      ? 'Stopping the command…'
      : wait.verifying
        ? 'Checking the result…'
        : wait.started
          ? connectHint(wait, label)
          : 'Opening the terminal…');
  return (
    <>
      <StatusNote tone={wait.error ? 'error' : wait.stalled ? 'warn' : 'busy'} title={title}>
        {command}
      </StatusNote>
      {install && !wait.error && (
        <ol className="setup-stages sm t2">
          <li aria-current={wait.verifying ? undefined : 'step'}>Install CLI</li>
          <li aria-current={wait.verifying ? 'step' : undefined}>Verify installation</li>
          <li>Sign in next</li>
        </ol>
      )}
      {wait.output && (
        <div className="setup-output card">
          <div className="row gap-2 sm t2">
            <Icon name="term" />
            <span className="grow">
              {label} {wait.kind}
            </span>
            {!wait.error && wait.started && `${Math.max(0, Math.floor((now - wait.started) / 1000))} s`}
          </div>
          <pre className="mono xs" data-testid="setup-command-output">
            {commandTail(wait.output)}
          </pre>
        </div>
      )}
      <div className="row wrap gap-2">
        {terminalId && (
          <button type="button" className="btn sm" onClick={() => showTerminal(terminalId)}>
            Open full terminal
          </button>
        )}
        {!wait.error && (
          <button type="button" className="btn sm" disabled={wait.stopping} onClick={onStop}>
            {install ? 'Stop command' : 'Cancel sign-in'}
          </button>
        )}
        {wait.error && command && (
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              if (navigator.clipboard) {
                void navigator.clipboard.writeText(command).then(
                  () => setCopied(true),
                  () => onCopy(command),
                );
              } else onCopy(command);
            }}
          >
            {copied ? 'Copied' : 'Copy command'}
          </button>
        )}
        {wait.error && /required command is missing/.test(wait.error) && needsNpm && (
          <a className="btn sm" href="https://nodejs.org/en/download" target="_blank" rel="noreferrer">
            Get Node.js
          </a>
        )}
      </div>
    </>
  );
}
