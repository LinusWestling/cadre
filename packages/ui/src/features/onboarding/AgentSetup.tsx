import {
  type AgentBackendInfo,
  APP_NAME,
  BACKEND_PROVIDER,
  type BackendId,
  HARNESSES,
  PROVIDERS,
} from '@aieditor/shared';
import { type ReactNode, useEffect, useState } from 'react';
import { usePref } from '../../design/hooks/usePref.ts';
import { Avatar, Icon } from '../../design/Icon.tsx';
import { ConfirmModal, Modal } from '../../design/Modal.tsx';
import { SetupPanel } from '../../design/SetupPanel.tsx';
import { StatusNote } from '../../design/StatusNote.tsx';
import {
  checkSummary,
  installScope,
  loginCommandFor,
  statusText,
} from '../../domains/agents/connectLogic.ts';
import { useAgents } from '../../domains/agents/data.ts';
import { lastPick, rememberBackend, rememberPick } from '../../domains/agents/picks.ts';
import { useConnect } from '../../domains/agents/useConnect.ts';
import { ACCOUNT_OPTIONS, recommendAgent, setupReady } from '../../domains/onboarding/logic.ts';
import { useSettings } from '../../domains/settings/data.ts';
import { useApp } from '../../state/app.tsx';
import { hideTerminal } from '../../state/terminalLink.ts';

import { SetupAccounts } from './SetupAccounts.tsx';
import { SetupCommand } from './SetupCommand.tsx';

export function AgentSetup({
  replay = false,
  paused = false,
  finishing = false,
  finishError = '',
  onBack,
  onFinish,
  onClose,
  dock,
}: {
  replay?: boolean;
  paused?: boolean;
  finishing?: boolean;
  finishError?: string;
  onBack?: () => void;
  onFinish: (agent?: AgentBackendInfo) => void;
  onClose?: () => void;
  dock?: ReactNode;
}) {
  const { repo, conn } = useApp();
  const { settings } = useSettings();
  const { agents, error, loading, recheck } = useAgents();
  const connect = useConnect(recheck, true);
  const [account, setAccount] = usePref<BackendId | ''>(
    `${APP_NAME}.setupAccount`,
    '',
    (value) => ACCOUNT_OPTIONS.find((option) => option.id === value)?.id ?? '',
  );
  const [other, setOther] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [slow, setSlow] = useState(false);
  const [manual, setManual] = useState(false);
  const [auto, setAuto] = useState(true);
  const pending = !agents && !error;
  useEffect(() => {
    if (!pending) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(timer);
  }, [pending]);

  const available = (agents ?? []).filter((a) => settings?.backends[a.backend]?.enabled !== false);
  const recommended =
    recommendAgent(available, settings, lastPick().provider, account || undefined) ??
    recommendAgent(available, settings, lastPick().provider);
  const fallback = account || ACCOUNT_OPTIONS.find(({ id }) => settings?.backends[id]?.enabled !== false)?.id;
  const id = recommended?.backend ?? (manual || agents?.length === 0 ? fallback : undefined);
  const label = id ? PROVIDERS[recommended?.provider ?? BACKEND_PROVIDER[id]].label : '';
  const ready = setupReady(recommended);
  const wait = connect.wait?.backend === id && !(ready && connect.wait?.error) ? connect.wait : null;
  const active = !!connect.wait && !connect.wait.error && !connect.wait.stalled;
  const argv = id && HARNESSES[id].install.argv;
  const installCommand = argv
    ?.map((word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`))
    .join(' ');
  const ensureAgent = () => recommended ?? (id ? { backend: id, provider: BACKEND_PROVIDER[id] } : undefined);

  const finish = (info?: AgentBackendInfo) => {
    hideTerminal();
    if (info) {
      const last = lastPick();
      rememberBackend(info.provider, info.backend);
      rememberPick(info.provider, last.provider === info.provider ? last.model : undefined, last.effort);
    }
    onFinish(info);
  };
  const autoFinish =
    ready &&
    auto &&
    !other &&
    !paused &&
    !finishError &&
    !finishing &&
    !confirm &&
    !active &&
    conn === 'open';
  // A short confirmation beat gives users time to see the result and open alternatives.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-probes of the same backend should not restart the beat.
  useEffect(() => {
    if (!autoFinish) return;
    const timer = setTimeout(() => finish(recommended), 1500);
    return () => clearTimeout(timer);
  }, [autoFinish, recommended?.backend]);

  const title = wait?.error
    ? wait.kind === 'install'
      ? `${label} wasn’t installed`
      : 'Sign-in wasn’t confirmed'
    : wait
      ? wait.kind === 'install'
        ? `Installing ${label}…`
        : `Finish signing in with ${label}`
      : confirm
        ? `Install ${label}?`
        : ready
          ? `${label} is ready`
          : recommended?.installed
            ? `${label} is installed`
            : pending
              ? 'Find a coding agent'
              : error && !manual
                ? `${APP_NAME} couldn’t check for agents`
                : available.some((agent) => agent.installed) || manual
                  ? 'Choose a coding agent'
                  : 'No coding agents found yet';
  const description = replay
    ? `Connect one agent for ${repo?.name ?? 'your project'}. Your draft stays where it is.`
    : `One agent is enough to start. ${APP_NAME} uses the CLI and account you choose.`;
  const choose = (backend: BackendId | '') => {
    setAuto(true);
    setAccount(backend);
    setConfirm(false);
  };
  const start = () => {
    const info = ensureAgent();
    if (!info) return;
    setConfirm(false);
    connect.install(info);
  };
  const login = recommended && loginCommandFor(recommended);
  const canAct = !!id && !ready && !active && !finishing && conn === 'open';
  const controls = (
    <>
      {onBack && (
        <button type="button" className="btn lg ghost" disabled={active || finishing} onClick={onBack}>
          {replay ? 'Change project' : 'Back'}
        </button>
      )}
      {!replay && (!pending || slow) && !ready && (
        <button
          type="button"
          className="btn lg ghost"
          disabled={active || finishing}
          onClick={() => finish()}
        >
          {pending ? 'Explore while checking' : 'Explore without an agent'}
        </button>
      )}
      <span className="sp" />
      {pending && !slow && (
        <button type="button" className="btn lg" disabled>
          Checking agents…
        </button>
      )}
      {confirm ? (
        <>
          <button type="button" className="btn lg" onClick={() => setConfirm(false)}>
            Cancel
          </button>
          <button type="button" className="btn lg pri" onClick={start} data-testid="connect-install-go">
            Run install
          </button>
        </>
      ) : ready ? (
        <button
          type="button"
          className="btn lg pri"
          disabled={finishing || active || conn !== 'open'}
          onClick={() => finish(recommended)}
          data-testid="ob-continue"
        >
          {finishing ? 'Opening your task…' : replay ? 'Return to task' : 'Continue to first task'}{' '}
          <Icon name="right" />
        </button>
      ) : canAct && (!recommended?.installed || (wait?.kind === 'install' && wait.error)) ? (
        <button
          type="button"
          className="btn lg pri"
          onClick={() => setConfirm(true)}
          data-testid="connect-install"
        >
          {wait ? 'Try again' : `Install ${label}`}
        </button>
      ) : canAct && login ? (
        <button
          type="button"
          className="btn lg pri"
          onClick={() => connect.signIn(recommended)}
          data-testid="connect-sign-in"
        >
          {wait ? 'Try again' : `Sign in with ${label}`}
        </button>
      ) : null}
    </>
  );

  const content = (
    <div className="stack gap-3">
      {finishError && (
        <StatusNote tone="error" title="Couldn’t save setup">
          {finishError}
        </StatusNote>
      )}
      {pending ? (
        <StatusNote
          tone="busy"
          title={slow ? 'Detection is taking longer than usual' : 'Detecting coding agents…'}
        >
          Checking installed CLIs and existing sign-ins.
        </StatusNote>
      ) : error && !manual ? (
        <StatusNote tone="error" title="Agent detection failed">
          {error.message}{' '}
          <button type="button" className="btn sm" onClick={() => setManual(true)}>
            Set up manually
          </button>
        </StatusNote>
      ) : null}
      {id && (
        <div
          className={`card pad setup-agent stack gap-3${ready ? ' ready' : ''}`}
          data-testid={`ob-agent-${recommended?.provider ?? BACKEND_PROVIDER[id]}`}
        >
          <div className="row gap-3 wrap">
            <Avatar provider={recommended?.provider ?? BACKEND_PROVIDER[id]} size="l" />
            <div className="grow">
              <b className="lg">{label}</b>
              <div className="t2 sm">
                {recommended?.version && `${recommended.version} · `}
                {statusText(recommended)}
              </div>
            </div>
            <span className={`chip${ready ? ' ac' : ''}`}>{ready ? 'Ready' : 'Recommended'}</span>
          </div>
          {confirm && !ready ? (
            <>
              <code className="card pad mono setup-path">{installCommand ?? HARNESSES[id].install.url}</code>
              <p className="sm t2">
                {installScope(id)} Working directory <code>{repo?.path}</code>.
              </p>
              <p className="sm t2">
                After installation, choose Sign in when you’re ready. {APP_NAME} checks that the CLI is
                available.
              </p>
            </>
          ) : wait ? (
            <SetupCommand
              wait={wait}
              label={label}
              command={wait.kind === 'install' ? installCommand : login?.join(' ')}
              needsNpm={argv?.[0] === 'npm'}
              onStop={() => (wait.kind === 'install' ? setConfirmStop(true) : void connect.stopWaiting())}
              onCopy={(command) => connect.copy(command, 'Command')}
            />
          ) : ready ? (
            <StatusNote tone="ok" title={autoFinish ? 'Opening your first task…' : 'Sign-in confirmed'}>
              {APP_NAME} will use this agent in {repo?.name ?? 'your project'}.
            </StatusNote>
          ) : (
            <p className="t2 sm">
              {recommended?.installed
                ? 'Sign in with your existing account. The agent handles authentication in its browser or terminal.'
                : `Review the command first. ${APP_NAME} checks the CLI after it installs, then lets you sign in.`}
            </p>
          )}
        </div>
      )}
      {!active && !confirm && (!pending || slow) && (
        <SetupAccounts
          account={account}
          selected={id}
          agents={available}
          settings={settings}
          ready={ready}
          other={other}
          onChoose={choose}
          onToggle={() => {
            setOther(!other);
            setAuto(false);
          }}
          onPick={(backend) => {
            choose(backend);
            setOther(false);
          }}
          onCopy={(command) => connect.copy(command, 'Environment command')}
        />
      )}
      <div className="row wrap gap-2">
        <button
          type="button"
          className="btn ghost sm"
          disabled={connect.checking || conn !== 'open'}
          aria-busy={connect.checking}
          onClick={() => void connect.check(false)}
          data-testid="connect-recheck"
        >
          <Icon name="refresh" size="s" />{' '}
          {connect.checking
            ? 'Checking again…'
            : error
              ? 'Retry detection'
              : wait?.error && wait.kind === 'install'
                ? 'I ran it · check again'
                : 'Check again'}
        </button>
        <span className="sm t3" role="status">
          {connect.checking || loading
            ? 'Checking installed agents and sign-ins…'
            : connect.summary ||
              (agents &&
                `Check complete · ${available.some((a) => a.installed) ? checkSummary(available).replace('Checked: ', '') : 'no agents found'}`)}
        </span>
      </div>
    </div>
  );

  const screen =
    replay && onClose ? (
      <Modal
        title="Agent setup"
        size="xl"
        closeButton
        onClose={onClose}
        className="setup-recovery"
        testId="onboarding-agents"
        footer={controls}
      >
        <h2 className="xxl">{title}</h2>
        <p className="t2 sm">{description}</p>
        {content}
        {dock}
      </Modal>
    ) : (
      <SetupPanel
        title={title}
        description={description}
        step={replay ? undefined : 'agent'}
        footer={controls}
      >
        {content}
      </SetupPanel>
    );

  return (
    <>
      {screen}
      {confirmStop && wait && !wait.error && (
        <ConfirmModal
          title="Stop installation?"
          body="This stops the installer. It may have already written some files. You can try again from here."
          confirmLabel="Stop installation"
          danger
          onCancel={() => setConfirmStop(false)}
          onConfirm={() => {
            setConfirmStop(false);
            void connect.stopWaiting();
          }}
        />
      )}
    </>
  );
}
