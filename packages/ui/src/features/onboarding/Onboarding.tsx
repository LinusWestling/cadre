import { type AgentBackendInfo, APP_NAME, type RepoInfo } from '@aieditor/shared';
import { type ReactNode, useEffect, useState } from 'react';
import { IconButton } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Glyph } from '../../design/layout.tsx';
import { SetupPanel } from '../../design/SetupPanel.tsx';
import { StatusNote } from '../../design/StatusNote.tsx';
import { ACCOUNT_NOTE, STARTER_TASK } from '../../domains/onboarding/logic.ts';
import {
  CRASH_REPORT_DETAIL,
  CRASH_REPORT_TITLE,
  useCrashReportChoice,
  useCrashReportQuestion,
} from '../../domains/settings/CrashReports.tsx';
import { useApp } from '../../state/app.tsx';
import { overlays } from '../../state/overlays.ts';
import { AgentSetup } from './AgentSetup.tsx';
import { ProjectStep } from './ProjectStep.tsx';
import { SetupAssembly } from './SetupAssembly.tsx';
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

function Welcome({ onStart }: { onStart: () => void }) {
  return (
    <div className="setup-welcome">
      <section>
        <h1>
          Start with a project.
          <br />
          See what your agent can do.
        </h1>
        <p className="lg t2">
          Run coding agents like Claude Code and Codex on your projects, with approvals and code review in one
          desktop app.
        </p>
        <ul className="setup-welcome-points">
          <li>
            <Glyph icon="folder" size="l" />
            <div>
              <b>Open a project</b>
              <div className="t2">Choose a repository or folder on this computer.</div>
            </div>
          </li>
          <li>
            <Glyph icon="agent" size="l" />
            <div>
              <b>Use an agent you have, or install one</b>
              <div className="t2">
                {APP_NAME} looks for existing installs and sign-ins. No {APP_NAME} account is needed.
              </div>
            </div>
          </li>
          <li>
            <Glyph icon="read" size="l" />
            <div>
              <b>Try a first task</b>
              <div className="t2">Choose where it works and review any edits.</div>
            </div>
          </li>
        </ul>
        <div className="row wrap gap-2">
          <button type="button" className="btn pri lg" onClick={onStart} data-testid="ob-start">
            Choose a project <Icon name="right" />
          </button>
        </div>
        <p className="sm t3 mt-2">{ACCOUNT_NOTE}</p>
      </section>
      <aside className="panel setup-example stack gap-3">
        <SetupAssembly stage="example" />
        <div className="row gap-3">
          <Glyph icon="read" size="l" />
          <div>
            <b>{STARTER_TASK.label}</b>
            <p className="sm t3">Example first task</p>
          </div>
        </div>
        <blockquote className="card pad t2 sm">“{STARTER_TASK.text}”</blockquote>
        <div className="row gap-2 sm t2">
          <Icon name="shield" /> You choose where the agent works.
        </div>
      </aside>
    </div>
  );
}

export function Onboarding({
  onDone,
  hidden,
  finishing,
  error,
}: {
  onDone: (agent?: AgentBackendInfo) => void;
  hidden: boolean;
  finishing: boolean;
  error: string;
}) {
  const { api, conn, repo, restoring } = useApp();
  const crashChoice = useCrashReportChoice();
  const crashQuestion = useCrashReportQuestion();
  const [step, setStep] = useState<'welcome' | 'project' | 'agent'>(() => (repo ? 'agent' : 'welcome'));
  const [path, setPath] = useState<string | null>(repo?.path ?? null);
  const [started, setStarted] = useState(!!repo);
  // Restoration can resolve after the first welcome render. Never overwrite an active project choice.
  useEffect(() => {
    if (!started && repo) {
      setStep('agent');
      setPath(repo.path);
      setStarted(true);
    }
  }, [repo, started]);

  const onOpen = (opened: RepoInfo) => {
    setPath(opened.path);
    setStep('agent');
  };
  if (crashChoice === null) {
    return (
      <main className="setup-scroll" hidden={hidden} data-testid="onboarding-crash-reports">
        <SetupPanel
          title={CRASH_REPORT_TITLE}
          description={CRASH_REPORT_DETAIL}
          footer={crashQuestion.continueButton}
        >
          {crashQuestion.toggle}
        </SetupPanel>
      </main>
    );
  }
  return (
    <main
      className="setup-scroll"
      hidden={hidden}
      data-testid={`onboarding-${step === 'agent' ? 'agents' : step}`}
    >
      {conn !== 'open' && (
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
                onClick={() => api.connect()}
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
      )}
      <div hidden={conn !== 'open'} inert={conn !== 'open' || hidden} className="setup-step">
        {step === 'welcome' && (
          <Welcome
            onStart={() => {
              setStarted(true);
              setStep('project');
            }}
          />
        )}
        {step === 'project' && (
          <ProjectStep
            path={path}
            paused={hidden}
            onSelect={setPath}
            onBack={() => setStep('welcome')}
            onNext={onOpen}
          />
        )}
        {step === 'agent' && (
          <AgentSetup
            replay={restoring || !repo}
            finishing={finishing}
            finishError={error}
            onBack={() => setStep('project')}
            onFinish={onDone}
          />
        )}
      </div>
    </main>
  );
}
