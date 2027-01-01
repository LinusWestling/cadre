import { type AgentBackendInfo, type BackendId, PROVIDERS, type ProviderId } from '@aieditor/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Avatar, Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import { Pane } from '../../design/Pane.tsx';
import { ApiKeyForm } from '../../domains/agents/ApiKeyForm.tsx';
import { recheckOnFocus } from '../../domains/agents/agentsSync.ts';
import { useAgents } from '../../domains/agents/data.ts';
import { lastPick, rememberBackend, rememberPick } from '../../domains/agents/picks.ts';
import { useConnect } from '../../domains/agents/useConnect.ts';
import {
  connectSetupTarget,
  moreProviders,
  nextSetupAgent,
  type SetupAttempt,
  type SetupTarget,
  setupAgentReady,
  setupProviders,
  setupRow,
  setupTargets,
} from '../../domains/onboarding/agents.ts';
import { useSettings } from '../../domains/settings/data.ts';
import { useApp } from '../../state/app.tsx';
import { hideTerminal } from '../../state/terminalLink.ts';
import { SetupSteps } from './SetupSteps.tsx';

export function AgentSetup({
  active = true,
  finishing = false,
  connectedBackends,
  onConnected,
  onBack,
  onFinish,
  onClose,
  dock,
  terminalButton,
}: {
  active?: boolean;
  finishing?: boolean;
  connectedBackends: readonly BackendId[];
  onConnected: (backend: BackendId) => void;
  onBack: () => void;
  onFinish: (agent?: AgentBackendInfo) => void;
  onClose?: () => void;
  dock?: ReactNode;
  terminalButton?: ReactNode;
}) {
  const { conn, repo } = useApp();
  const { settings } = useSettings();
  const { agents, byBackend, error, reload, recheck } = useAgents();
  const connect = useConnect(recheck, true);
  const last = connectedBackends.at(-1);
  const verified = new Set(connectedBackends);
  const [choosing, setChoosing] = useState<ProviderId>();
  const [attempt, setAttempt] = useState<SetupAttempt>();
  const [more, setMore] = useState(false);
  const [stopping, setStopping] = useState(false);
  const running = useRef<{ command: boolean } | null>(null);
  const stop = useRef(connect.stopWaiting);
  stop.current = connect.stopWaiting;
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => (active && conn === 'open' ? recheckOnFocus(recheck) : undefined), [active, conn, recheck]);
  useEffect(() => {
    if (active) heading.current?.focus({ preventScroll: true });
    else setAttempt(undefined);
    return () => {
      const pending = running.current;
      running.current = null;
      if (pending?.command) {
        void stop.current();
        hideTerminal();
      }
    };
  }, [active]);

  const enabled = (backend: BackendId) => settings?.backends[backend]?.enabled !== false;
  const ready = setupProviders.flatMap((provider) =>
    (agents ?? []).filter(
      (info) =>
        info.provider === provider &&
        enabled(info.backend) &&
        setupTargets(provider, enabled).some((target) => target.backend === info.backend) &&
        setupAgentReady(info, verified),
    ),
  );
  const selected = nextSetupAgent(ready, last);
  const unavailable = !repo || conn !== 'open' || finishing || stopping;
  const busy = !!attempt && !attempt.failed;
  const disabled = unavailable || busy || (!!connect.wait && !connect.wait.error && !connect.wait.stalled);

  function cancel() {
    const pending = running.current;
    running.current = null;
    setAttempt(undefined);
    if (!pending?.command) return;
    setStopping(true);
    void connect.stopWaiting().finally(() => setStopping(false));
    hideTerminal();
  }

  function connected(backend: BackendId) {
    running.current = null;
    setAttempt(undefined);
    onConnected(backend);
    hideTerminal();
  }

  function start(target: SetupTarget) {
    if (running.current || disabled) return;
    const token = { command: false };
    running.current = token;
    setChoosing(undefined);
    connectSetupTarget(
      target,
      byBackend.get(target.backend),
      connect,
      () => running.current === token,
      (phase, failed) => {
        token.command = phase !== 'key' && !failed;
        if (failed) running.current = null;
        if (phase === 'key') hideTerminal();
        setAttempt({ target, phase, ...(failed ? { failed } : {}) });
      },
      connected,
    );
  }

  function finish() {
    if (finishing) return;
    cancel();
    hideTerminal();
    if (selected) {
      const previous = lastPick();
      rememberBackend(selected.provider, selected.backend);
      rememberPick(
        selected.provider,
        previous.provider === selected.provider ? previous.model : undefined,
        previous.effort,
      );
    }
    onFinish(selected);
  }

  const footer = (
    <>
      <button
        type="button"
        className="btn lg ghost"
        onClick={() => {
          cancel();
          onBack();
        }}
        disabled={finishing}
      >
        Back
      </button>
      <button
        type="button"
        className={`btn lg${selected ? ' pri' : ''}`}
        onClick={finish}
        disabled={finishing}
        data-testid="ob-continue"
      >
        Next
      </button>
    </>
  );

  function row(provider: ProviderId) {
    const targets = setupTargets(provider, enabled);
    const state = setupRow(error ? undefined : agents, targets, choosing === provider, last, verified);
    const current = attempt?.target.provider === provider ? attempt : undefined;
    const working = current && !current.failed && current.phase !== 'key';
    const key = current && current.phase === 'key';
    const keyRun = key ? running.current : null;
    const label = current?.phase === 'install' ? 'Install failed' : 'Sign-in failed';
    return (
      <li
        className="setup-agent-row"
        key={provider}
        data-installed={state.installed}
        data-testid={`ob-agent-${provider}`}
      >
        <div className="setup-agent-line">
          <Avatar provider={provider} />
          <b>{PROVIDERS[provider].label}</b>
          <div className="setup-agent-action" key={current?.phase ?? state.action} aria-live="polite">
            {current?.failed ? (
              <>
                <span className="bad-t sm">{label}</span>
                <button
                  type="button"
                  className="btn sm"
                  disabled={disabled}
                  onClick={() => start(current.target)}
                >
                  Retry
                </button>
              </>
            ) : working ? (
              <>
                <span className="setup-agent-spinner" aria-hidden="true" />
                <span>{current.phase === 'install' ? 'Installing' : 'Signing in'}</span>
                <button type="button" className="btn sm ghost" onClick={cancel}>
                  Cancel
                </button>
              </>
            ) : key ? null : state.action === 'ready' ? (
              <span className="setup-agent-ready">
                <Icon name="check" size="s" /> {state.method}
              </span>
            ) : state.action === 'methods' ? (
              targets.map((target) => (
                <button
                  type="button"
                  key={target.method}
                  className="btn sm"
                  disabled={disabled}
                  onClick={() => start(target)}
                >
                  {target.method}
                </button>
              ))
            ) : state.action === 'install' ? (
              <button
                type="button"
                className="btn sm"
                disabled={disabled}
                onClick={() => {
                  const only = targets.length === 1 ? targets[0] : undefined;
                  if (only) start(only);
                  else setChoosing(provider);
                }}
              >
                Install
              </button>
            ) : null}
          </div>
        </div>
        {key && (
          <ApiKeyForm
            backend={current.target.backend}
            compact
            onSaved={() => {
              if (keyRun && running.current === keyRun) connected(current.target.backend);
            }}
            onClose={() => {
              if (running.current === keyRun) cancel();
            }}
          />
        )}
      </li>
    );
  }

  const list = (
    <div className="setup-agent-list">
      {error && (
        <div className="setup-agent-line">
          <span className="bad-t sm" role="status">
            Detection failed
          </span>
          <button type="button" className="btn sm" onClick={() => void reload().catch(() => {})}>
            Retry
          </button>
        </div>
      )}
      <div className="setup-agent-rows">
        <ul>{setupProviders.slice(0, -moreProviders.length).map(row)}</ul>
        <div className="setup-agent-more" data-expanded={more} inert={!more}>
          <ul>{moreProviders.map(row)}</ul>
        </div>
      </div>
      <button
        type="button"
        className="btn ghost sm setup-more-toggle"
        aria-expanded={more}
        onClick={() => setMore(!more)}
      >
        {more ? 'Show less' : 'Show more'}
      </button>
    </div>
  );

  if (onClose) {
    return (
      <Modal
        title="Agents"
        size="xl"
        closeButton
        onClose={() => {
          cancel();
          onClose();
        }}
        className="setup-recovery"
        testId="onboarding-agents"
        actions={terminalButton}
        footer={footer}
      >
        {list}
        {dock}
      </Modal>
    );
  }
  return (
    <div className="setup-step">
      <SetupSteps step={2} />
      <Pane className="setup-project setup-agent-panel" aria-labelledby="setup-agents-title">
        <div className="setup-project-content">
          <h1 className="xxl" tabIndex={-1} ref={heading} data-setup-focus id="setup-agents-title">
            Agents
          </h1>
          {list}
          <footer className="setup-agent-footer">{footer}</footer>
        </div>
      </Pane>
    </div>
  );
}
