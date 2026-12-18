import {
  type AgentBackendInfo,
  APP_NAME,
  type DiscoveredRepo,
  PROVIDERS,
  type ProviderId,
} from '@aieditor/shared';
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { useRpc } from '../../api/hooks.ts';
import { Avatar, Icon } from '../../design/Icon.tsx';
import { ConnectButtons, ConnectHint, useConnect } from '../../domains/agents/AgentConnect.tsx';
import { useAgentStatus } from '../../domains/agents/data.ts';
import { useApp } from '../../state/app.tsx';
import { desktop } from '../../state/desktop.ts';

/**
 * Two steps, then straight into the app (D42): everything else (first task, review, preview, phone) is taught
 * in place by the Getting started checklist, once there is something to show.
 */
const STEPS = ['Project', 'Agents'] as const;

/** What the shell docks under every step (the terminal drawer that Install / Sign in run in, toasts). */
const Dock = createContext<ReactNode>(null);

function Frame({
  step,
  title,
  sub,
  children,
  footer,
}: {
  step: number;
  title: string;
  sub: string;
  children: React.ReactNode;
  footer: React.ReactNode;
}) {
  const dock = useContext(Dock);
  // A new step moves focus to its title, so a screen reader announces where the user is.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="win app" data-testid={`onboarding-${STEPS[step]?.toLowerCase().split(' ')[0]}`}>
      <div className="top" style={{ gridTemplateColumns: '1fr auto 1fr' }}>
        <div className="l">
          <span className="t3 sm">Welcome to {APP_NAME}</span>
        </div>
        <span />
        <div className="r" />
      </div>
      <div className="ob">
        <ol className="steps2" aria-label="Setup steps">
          {STEPS.map((s, i) => (
            <li
              key={s}
              className={i === step ? 'on' : i < step ? 'done' : ''}
              aria-current={i === step ? 'step' : undefined}
            >
              <i aria-hidden>{i < step ? '✓' : i + 1}</i>
              {s}
            </li>
          ))}
        </ol>
        <section className="panel obcard" aria-labelledby="ob-title">
          <div>
            <h1 id="ob-title" className="xxl" ref={heading} tabIndex={-1}>
              {title}
            </h1>
            <div className="t2" style={{ marginTop: 4 }}>
              {sub}
            </div>
          </div>
          <div className="stack" style={{ gap: 'var(--s3)', flex: 1, minHeight: 0, overflow: 'auto' }}>
            {children}
          </div>
          <div className="ft">{footer}</div>
        </section>
      </div>
      {dock}
    </div>
  );
}

/* ---------------- ob-repo ---------------- */
function RepoStep({ onNext }: { onNext: () => void }) {
  const { api, setRepo } = useApp();
  const discovered = useRpc('repo.discover', {});
  const found: DiscoveredRepo[] = discovered.data ?? [];
  const [picked, setPicked] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const path = picked ?? (typed.trim() || null);
  const choose = async () => {
    if (desktop) {
      const p = await desktop.pickFolder();
      if (p) {
        setPicked(p);
        setError(null);
      }
    }
  };
  const open = async () => {
    if (!path) return;
    setBusy(true);
    setError(null);
    try {
      const info = await api.call('repo.open', { path, folder: true });
      setRepo(info);
      onNext();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };

  return (
    <Frame
      step={0}
      title="Pick a project"
      sub="A folder with code on this computer. Agents work on it right where it is."
      footer={
        <>
          {!path && (
            <span className="t3 sm" data-testid="ob-need-folder">
              Choose a folder first
            </span>
          )}
          <button
            type="button"
            className="btn pri lg"
            disabled={!path || busy}
            onClick={() => void open()}
            data-testid="ob-continue"
          >
            Continue
          </button>
        </>
      }
    >
      <button
        type="button"
        className={`opt${picked && !found.some((f) => f.path === picked) ? ' on' : ''}`}
        style={{ textAlign: 'left', width: '100%' }}
        onClick={choose}
        disabled={!desktop}
        aria-pressed={!!picked && !found.some((f) => f.path === picked)}
        data-testid="ob-choose"
      >
        <span
          aria-hidden
          className={`radio${picked && !found.some((f) => f.path === picked) ? ' on' : ''}`}
        />
        <div className="grow">
          <b>Choose a folder…</b>
          <div className="t3 sm">
            {picked && !found.some((f) => f.path === picked)
              ? picked
              : 'A project, or a folder with several projects in it'}
          </div>
        </div>
        <Icon name="folder" />
      </button>
      {!desktop && (
        <label className="in">
          <Icon name="folder" size="s" />
          <input
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              setPicked(null);
            }}
            placeholder="/path/to/project"
            aria-label="Project path"
            data-testid="ob-path"
          />
        </label>
      )}
      {found.length > 0 && <div className="cap mt-2">Projects found on this computer</div>}
      {found.map((r) => (
        <button
          type="button"
          key={r.path}
          className={`opt${picked === r.path ? ' on' : ''}`}
          style={{ alignItems: 'center', textAlign: 'left', width: '100%' }}
          aria-pressed={picked === r.path}
          onClick={() => {
            setPicked(r.path);
            setError(null);
          }}
          data-testid="ob-found"
        >
          <span aria-hidden className={`radio${picked === r.path ? ' on' : ''}`} />
          <div className="grow">
            <b>{r.name}</b>
            <div className="t3 mono xs">{r.path}</div>
          </div>
          <span className="chip mono">
            <Icon name="branch" size="s" />
            {r.branch ?? 'repo'}
            {r.dirty ? ` · ${r.dirty} changed` : ' · clean'}
          </span>
        </button>
      ))}
      {error && (
        <div className="note-k" style={{ background: 'var(--bad-soft)', borderColor: 'var(--bad-line)' }}>
          {error}
        </div>
      )}
    </Frame>
  );
}

/* ---------------- ob-agents ---------------- */
/** How each way in is paid for, in the user's words (not the transport). */
const BACKEND_NAME: Record<string, string> = {
  'claude-native': 'Claude subscription',
  'claude-acp': 'API key',
  'codex-acp': 'ChatGPT account',
  'antigravity-acp': 'Google account',
  'gemini-cli-acp': 'API key',
  'kimi-acp': 'Kimi account',
  'minimax-acp': 'MiniMax account',
};

function loginText(a: AgentBackendInfo): string {
  const l = a.login;
  if (l.status === 'signed-in') return `signed in${l.plan ? ` · ${l.plan}` : ''}`;
  if (l.status === 'expired') return 'sign-in expired';
  if (l.status === 'signed-out') return 'not signed in yet';
  return 'sign-in not checked yet';
}

function AgentsStep({ onBack, onNext, again }: { onBack: () => void; onNext: () => void; again?: boolean }) {
  const { agents, pending, recheck } = useAgentStatus();
  const connect = useConnect(recheck);
  const providers = Object.keys(PROVIDERS) as ProviderId[];
  const ready = (p: ProviderId) =>
    agents?.some((a) => a.provider === p && a.installed && a.login.status === 'signed-in');
  const count = providers.filter(ready).length;
  return (
    <Frame
      step={1}
      title="Connect your coding agents"
      sub={`${APP_NAME} runs the coding agents you already use. One is enough to start; add more any time.`}
      footer={
        <>
          {!again && (
            <button type="button" className="btn lg ghost" onClick={onBack}>
              Back
            </button>
          )}
          {count === 0 && agents !== undefined && (
            <span className="t3 sm" data-testid="ob-no-agent">
              You can set one up later from Getting started
            </span>
          )}
          <button
            type="button"
            className={`btn lg${count > 0 ? ' pri' : ''}`}
            onClick={onNext}
            data-testid="ob-continue"
          >
            {count > 0
              ? `Start with ${count} agent${count === 1 ? '' : 's'}`
              : 'Continue without a connected agent'}
          </button>
        </>
      }
    >
      {agents === undefined && !pending && (
        <div className="note-k">
          <Icon name="warn" size="s" />
          Agent detection is not available in this build yet. You can still continue; each CLI keeps its own
          login.
        </div>
      )}
      {providers.map((p) => {
        const list = agents?.filter((a) => a.provider === p) ?? [];
        const found = list.filter((a) => a.installed);
        const pick = found.find((a) => a.login.status !== 'signed-in') ?? list[0];
        return (
          <div className="card pad stack gap-2" key={p} data-testid={`ob-agent-${p}`}>
            <div className="row">
              <Avatar provider={p} size="l" />
              <div className="grow">
                <b>{PROVIDERS[p].label}</b>{' '}
                <span className="t3 mono xs">{found[0]?.version ?? (agents ? 'not found' : '')}</span>
                <div className="t2 xs">
                  {found.length
                    ? found.map((a) => `${BACKEND_NAME[a.backend]}: ${loginText(a)}`).join(' · ')
                    : agents
                      ? 'Not installed yet. Install it, then sign in.'
                      : 'Checking…'}
                </div>
              </div>
              {ready(p) ? (
                <span className="chip ac">
                  <Icon name="check" size="s" />
                  ready
                </span>
              ) : (
                <ConnectButtons info={pick} connect={connect} />
              )}
            </div>
            {!ready(p) && <ConnectHint info={pick} connect={connect} />}
          </div>
        );
      })}
      <div className="t3 sm">
        Each agent keeps its own sign-in. {APP_NAME} never sees your password or tokens.
      </div>
    </Frame>
  );
}

/**
 * First run (ob-*): shown on the desktop until `settings.onboarded` is true. Never shown on a paired phone.
 * `again`: opened from Settings → Agents → Run setup again; starts at the agents step and can be closed.
 */
export function Onboarding({
  onDone,
  again,
  dock,
}: {
  onDone: () => void;
  again?: boolean;
  /** Rendered inside the window under each step (the shell's terminal drawer and toasts). */
  dock?: ReactNode;
}) {
  const [step, setStep] = useState(again ? 1 : 0);
  const body = (
    <Dock.Provider value={dock}>
      {step === 0 ? (
        <RepoStep onNext={() => setStep(1)} />
      ) : (
        <AgentsStep onBack={() => setStep(0)} onNext={onDone} again={again} />
      )}
    </Dock.Provider>
  );
  if (!again) return body;
  return (
    <>
      {body}
      <button
        type="button"
        className="btn sm ghost"
        style={{ position: 'fixed', top: 10, right: 14, zIndex: 50 }}
        onClick={onDone}
        data-testid="ob-close"
      >
        <Icon name="x" size="s" />
        Close
      </button>
    </>
  );
}
