import { type AgentBackendInfo, APP_NAME, type BackendId } from '@aieditor/shared';
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { IconButton } from '../../design/controls.tsx';
import { useMedia } from '../../design/hooks/useMedia.ts';
import { SetupPanel } from '../../design/SetupPanel.tsx';
import { StatusNote } from '../../design/StatusNote.tsx';
import { useCrashReportChoice } from '../../domains/settings/CrashReports.tsx';
import { useSettings } from '../../domains/settings/data.ts';
import { useApp } from '../../state/app.tsx';
import { overlays } from '../../state/overlays.ts';
import { AgentSetup } from './AgentSetup.tsx';
import { ProjectStep } from './ProjectStep.tsx';
import { SharingStep } from './SharingStep.tsx';
import { WelcomeMark } from './WelcomeMark.tsx';
import './onboarding.css';

export function SetupBar({ actions }: { actions: ReactNode }) {
  const { repo } = useApp();
  return (
    <header className="top setup-bar">
      <div className="l">
        <span className="setup-brand">
          <img src="/icons/icon-192.png" alt="" width="24" height="24" />
          {APP_NAME}
        </span>
      </div>
      <span className="t3 sm ell">{repo?.name}</span>
      <div className="r">
        {actions}
        <IconButton icon="gear" label="Settings" ghost onClick={() => overlays.openSettings()} />
      </div>
    </header>
  );
}

function Welcome({ onStart, leaving, visible }: { onStart: () => void; leaving: boolean; visible: boolean }) {
  useEffect(() => {
    if (!visible || leaving) return;
    const enter = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || event.defaultPrevented || event.target !== document.body) return;
      event.preventDefault();
      onStart();
    };
    window.addEventListener('keydown', enter);
    return () => window.removeEventListener('keydown', enter);
  }, [onStart, leaving, visible]);
  return (
    <div className="setup-welcome">
      <WelcomeMark visible={visible} leaving={leaving} />
      <div className="setup-welcome-controls">
        <h1>Get started</h1>
        <button
          type="button"
          className="btn pri lg"
          onClick={onStart}
          data-testid="ob-start"
          data-setup-focus
        >
          Next
        </button>
      </div>
    </div>
  );
}

const steps = ['welcome', 'project', 'agent', 'sharing'] as const;
type Step = (typeof steps)[number];
const initialMotion = (step: Step) => ({ step, previous: null as Step | null, direction: 1, duration: 0 });

export function Onboarding({
  onDone,
  hidden,
  leaving,
  disconnected,
  finishing,
  error,
}: {
  onDone: (crash: boolean | undefined, analytics: boolean, agent?: AgentBackendInfo) => void;
  hidden: boolean;
  leaving: boolean;
  disconnected: boolean;
  finishing: boolean;
  error: string;
}) {
  const { conn, repo } = useApp();
  const reduced = useMedia('(prefers-reduced-motion: reduce)');
  const [motion, setMotion] = useState(() => initialMotion(repo ? 'agent' : 'welcome'));
  const savedCrash = useCrashReportChoice();
  const { settings } = useSettings();
  const [crashDraft, setCrashDraft] = useState<boolean>();
  const [analyticsDraft, setAnalyticsDraft] = useState<boolean>();
  const [agent, setAgent] = useState<AgentBackendInfo>();
  const crash = savedCrash === undefined ? undefined : (crashDraft ?? savedCrash ?? true);
  const analytics = analyticsDraft ?? settings?.shareAnalytics ?? false;
  const [started, setStarted] = useState(!!repo);
  const [connectedBackends, setConnectedBackends] = useState<BackendId[]>([]);
  const [seededPath, setSeededPath] = useState(repo?.path);
  const { step, previous, direction, duration } = motion;
  const online = conn === 'open';
  const blocked = disconnected && !leaving;
  const projectLayer = useRef<HTMLDivElement>(null);
  const flow = useRef<HTMLDivElement>(null);
  const welcomeControls = useRef<{ opacity: string; transform: string }>(null);
  const handoff = useRef(new Map<string, { opacity: string; transform: string }>());
  const projectScroll = useRef(0);
  const wasBlocked = useRef(false);
  useLayoutEffect(() => {
    if (wasBlocked.current && !blocked && !hidden) {
      flow.current
        ?.querySelector<HTMLElement>('.setup-layer:not([inert]) [data-setup-focus]')
        ?.focus({ preventScroll: true });
    }
    wasBlocked.current = blocked;
  }, [blocked, hidden]);
  useLayoutEffect(() => {
    if (step === 'project' && projectLayer.current) projectLayer.current.scrollTop = projectScroll.current;
  }, [step]);

  useEffect(() => {
    if (!started && repo) {
      setMotion(initialMotion('agent'));
      setSeededPath(repo.path);
      setStarted(true);
    }
  }, [repo, started]);

  useEffect(() => {
    if (!previous) return;
    const timer = setTimeout(() => setMotion((current) => ({ ...current, previous: null })), duration);
    return () => clearTimeout(timer);
  }, [previous, duration]);

  const go = (to: Step) => {
    if (step === 'project' && projectLayer.current) projectScroll.current = projectLayer.current.scrollTop;
    const controls = step === 'welcome' && flow.current?.querySelector('.setup-welcome-controls');
    if (controls) {
      const { opacity, transform } = getComputedStyle(controls);
      welcomeControls.current = { opacity, transform };
    }
    handoff.current = new Map(
      Array.from(
        flow.current?.querySelectorAll<HTMLElement>('[data-phase="enter"],[data-phase="exit"]') ?? [],
        (layer) => {
          const { opacity, transform } = getComputedStyle(layer);
          return [layer.dataset.step ?? '', { opacity, transform }];
        },
      ),
    );
    setStarted(true);
    setMotion((current) => {
      if (current.step === to) return current;
      if (reduced) return initialMotion(to);
      return {
        step: to,
        previous: current.step,
        direction: steps.indexOf(to) > steps.indexOf(current.step) ? 1 : -1,
        duration: current.step === 'welcome' ? 500 : 280,
      };
    });
  };
  return (
    <main
      className="setup-scroll"
      hidden={hidden}
      inert={leaving}
      data-testid={`onboarding-${step === 'agent' ? 'agents' : step}`}
    >
      {blocked && <SetupConnection />}
      <div
        hidden={blocked}
        inert={blocked || hidden}
        className="setup-flow"
        ref={flow}
        data-from-welcome={previous === 'welcome' ? '' : undefined}
        style={
          {
            '--setup-direction': direction,
            '--setup-duration': `${duration}ms`,
            '--setup-controls-opacity': welcomeControls.current?.opacity,
            '--setup-controls-transform': welcomeControls.current?.transform,
          } as CSSProperties
        }
      >
        {steps.map((name) => {
          const active = name === step;
          const leaving = previous === name;
          const visible = active || leaving;
          if (!visible && !(started && (name === 'project' || (name === 'agent' && step === 'sharing'))))
            return null;
          const sample = previous ? handoff.current.get(name) : undefined;
          return (
            <div
              key={name}
              ref={name === 'project' ? projectLayer : undefined}
              className={`setup-layer setup-layer-${name}`}
              data-step={name}
              style={
                sample
                  ? ({
                      '--setup-from-opacity': sample.opacity,
                      '--setup-from-transform': sample.transform,
                    } as CSSProperties)
                  : undefined
              }
              data-phase={active ? (previous ? 'enter' : 'active') : leaving ? 'exit' : 'parked'}
              hidden={!visible}
              inert={!active}
            >
              {name === 'welcome' && (
                <Welcome
                  onStart={() => go('project')}
                  leaving={leaving}
                  visible={visible && !blocked && !hidden}
                />
              )}
              {name === 'project' && (
                <ProjectStep
                  initialPath={seededPath}
                  active={active && !hidden && online}
                  onNext={() => go('agent')}
                />
              )}
              {name === 'agent' && (
                <AgentSetup
                  connectedBackends={connectedBackends}
                  onConnected={(id) =>
                    setConnectedBackends((current) => [...current.filter((prior) => prior !== id), id])
                  }
                  active={active && !hidden && !leaving}
                  finishing={finishing}
                  onBack={() => go('project')}
                  onFinish={(selected) => {
                    setAgent(selected);
                    go('sharing');
                  }}
                />
              )}
              {name === 'sharing' && (
                <SharingStep
                  active={active && !hidden && !leaving}
                  crash={crash}
                  analytics={analytics}
                  onCrash={setCrashDraft}
                  onAnalytics={setAnalyticsDraft}
                  onBack={() => go('agent')}
                  onNext={() => {
                    setCrashDraft(crash);
                    setAnalyticsDraft(analytics);
                    onDone(crash, analytics, agent);
                  }}
                  busy={finishing || !online}
                  error={error}
                />
              )}
            </div>
          );
        })}
      </div>
    </main>
  );
}

export function SetupConnection({ onRetry }: { onRetry?: () => void }) {
  const { api, conn } = useApp();
  return (
    <div className="setup-connection">
      <SetupPanel
        title={
          conn === 'connecting'
            ? `Connecting to ${APP_NAME}…`
            : `${APP_NAME} can’t reach its background service`
        }
        description="Your setup choices stay here while the connection recovers."
        footer={
          <button
            type="button"
            className="btn pri lg"
            onClick={onRetry ?? (() => api.retry())}
            disabled={conn === 'connecting'}
            data-testid="conn-retry"
          >
            {conn === 'connecting' ? 'Connecting…' : 'Retry connection'}
          </button>
        }
      >
        <StatusNote
          tone={conn === 'connecting' ? 'busy' : 'warn'}
          title={
            conn === 'unauthorized'
              ? 'Desktop authorization required'
              : conn === 'connecting'
                ? 'Contacting the background service'
                : 'Connection offline'
          }
        >
          {conn === 'unauthorized'
            ? 'Reopen the desktop app to authorize this window.'
            : `If retrying fails, quit and reopen ${APP_NAME}.`}
        </StatusNote>
      </SetupPanel>
    </div>
  );
}
