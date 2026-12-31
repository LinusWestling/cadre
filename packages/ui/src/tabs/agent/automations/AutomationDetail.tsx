import {
  type Automation,
  type AutomationRun,
  type AutomationState,
  modelLabel,
  PROVIDERS,
} from '@aieditor/shared';
import { Icon, Toggle } from '../../../design/index.ts';
import {
  cadence,
  canContinue,
  displayTime,
  issueSource,
  NOTIFICATIONS,
  runTitle,
  sourceName,
  sources,
} from './model.ts';
import {
  Back,
  Cap,
  Identity,
  Meta,
  ResultMark,
  RunContext,
  RunRows,
  SourceIcon,
  Upcoming,
} from './parts.tsx';

function agentLabel(job: Automation) {
  return [PROVIDERS[job.provider].label, job.model && modelLabel(job.model, undefined), job.effort]
    .filter(Boolean)
    .join(' · ');
}

function OpenSession({
  id,
  primary,
  onOpen,
}: {
  id: string;
  primary?: boolean;
  onOpen: (id: string) => void;
}) {
  return (
    <button type="button" className={primary ? 'btn pri' : 'btn auto-continue'} onClick={() => onOpen(id)}>
      <Icon name="term" />
      Open session
    </button>
  );
}

export function AutomationDetail({
  job,
  repo,
  runs,
  now,
  access,
  allowed,
  busy,
  previewing,
  onBack,
  onEdit,
  onPreview,
  onToggle,
  onRemove,
  onOpenRun,
  onContinue,
  onOpenSession,
  onIntegrations,
}: {
  job: Automation;
  repo: string;
  runs: AutomationRun[];
  now: number;
  access: AutomationState['access'];
  allowed: boolean;
  busy: boolean;
  previewing: boolean;
  onBack: () => void;
  onEdit: () => void;
  onPreview: () => void;
  onToggle: (enabled: boolean) => void;
  onRemove: () => void;
  onOpenRun: (run: AutomationRun) => void;
  onContinue: (run: AutomationRun) => void;
  onOpenSession: (id: string) => void;
  onIntegrations: () => void;
}) {
  const [latest, ...earlier] = runs;
  return (
    <>
      <div className="auto-toolbar">
        <Back onClick={onBack}>Automations</Back>
        <div className="auto-actions">
          <button type="button" className="btn" onClick={onEdit}>
            <Icon name="edit" />
            Edit
          </button>
          {allowed ? (
            <button
              type="button"
              className="btn pri"
              disabled={busy}
              aria-busy={previewing}
              onClick={onPreview}
            >
              <Icon name="play" />
              {previewing ? 'Preparing…' : 'Preview run'}
            </button>
          ) : (
            <button type="button" className="btn" onClick={onIntegrations}>
              Manage access
            </button>
          )}
        </div>
      </div>
      <Identity source={job.source} name={<h1>{job.name}</h1>} repo={repo} />
      <div className="auto-columns">
        <div className="auto-stack">
          {latest && (
            <section className="auto-section auto-latest">
              <Cap action={<small>{displayTime(latest.at, now)}</small>}>Latest run</Cap>
              <div className="auto-tile">
                <div className="auto-highlight">
                  <ResultMark run={latest} />
                  <b>{runTitle(latest, true)}</b>
                </div>
                <RunContext run={latest} excerpt />
                <div className="auto-actions">
                  <button type="button" className="btn ghost" onClick={() => onOpenRun(latest)}>
                    View run <Icon name="cr" size="s" />
                  </button>
                  {latest.sessionId && <OpenSession id={latest.sessionId} onOpen={onOpenSession} />}
                  {canContinue(latest, access) && (
                    <button type="button" className="btn auto-continue" onClick={() => onContinue(latest)}>
                      <Icon name="term" />
                      Continue in chat
                    </button>
                  )}
                </div>
              </div>
            </section>
          )}
          {(!latest || earlier.length > 0) && (
            <section className="auto-section">
              <Cap>{latest ? 'Earlier runs' : 'Run history'}</Cap>
              <RunRows runs={earlier} now={now} onOpen={onOpenRun} />
            </section>
          )}
        </div>
        <div className="auto-stack">
          <section className="auto-tile">
            <Cap
              action={
                <Toggle
                  on={job.enabled}
                  label="Enabled"
                  disabled={busy || (!allowed && !job.enabled)}
                  onChange={onToggle}
                />
              }
            >
              Schedule
            </Cap>
            <p className="auto-cadence">{cadence(job.schedule)}</p>
            <Upcoming on={job.enabled} allowed={allowed} next={job.nextAt} now={now} />
          </section>
          <section className="auto-tile auto-settings">
            <Cap>Setup</Cap>
            <Meta icon={<SourceIcon source={job.source} />} label="Source">
              {job.source.kind === 'none' ? 'Repository only' : sourceName(job.source)}
            </Meta>
            {issueSource(job.source) && (
              <>
                <Meta icon="read" label={sources[job.source.kind].detail}>
                  {job.source.project}
                </Meta>
                <Meta icon="file" label="Context">
                  {sources[job.source.kind].context}
                </Meta>
                <Meta icon="shield" label="Access">
                  {allowed ? 'Read only' : 'Access off'}
                </Meta>
              </>
            )}
            {job.source.kind === 'mcp' && (
              <Meta icon="file" label="Context">
                MCP tools in chat
              </Meta>
            )}
            <Meta icon="agent" label="Agent">
              {agentLabel(job)}
            </Meta>
            <Meta icon="bell" label="Notify">
              {NOTIFICATIONS[job.notify]}
            </Meta>
            <details className="auto-prompt">
              <summary>
                <Icon name="term" />
                <span className="grow">Prompt</span>
                <Icon name="cr" size="s" />
              </summary>
              <p>{job.prompt}</p>
            </details>
          </section>
          <div className="auto-delete">
            <button className="btn ghost danger" type="button" disabled={busy} onClick={onRemove}>
              <Icon name="trash" />
              Delete automation
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

export function AutomationRunView({
  run,
  now,
  access,
  onBack,
  onEdit,
  onContinue,
  onOpenSession,
  onIntegrations,
}: {
  run: AutomationRun;
  now: number;
  access: AutomationState['access'];
  onBack: () => void;
  onEdit?: () => void;
  onContinue: () => void;
  onOpenSession: (id: string) => void;
  onIntegrations: () => void;
}) {
  const canOpenChat = canContinue(run, access);
  return (
    <div className="auto-run">
      <Back onClick={onBack}>{run.job.name}</Back>
      <h1>{runTitle(run, true)}</h1>
      <p className="auto-run-meta">
        {displayTime(run.at, now)} · {agentLabel(run.job)}
        {issueSource(run.job.source) ? ' · Read only' : run.sessionId ? '' : ' · Manual send'}
      </p>
      <div className="auto-stack">
        <section className="auto-tile auto-run-context">
          <Cap action={<SourceIcon source={run.job.source} />}>
            {run.job.source.kind === 'none' ? 'Repository only' : sourceName(run.job.source)}
          </Cap>
          <RunContext run={run} />
          <h2>Instructions</h2>
          <p className="auto-context">{run.job.prompt}</p>
        </section>
        <div className="auto-actions">
          {run.sessionId && <OpenSession primary id={run.sessionId} onOpen={onOpenSession} />}
          {canOpenChat && (
            <button className="btn pri" type="button" onClick={onContinue}>
              Continue in chat <Icon name="right" />
            </button>
          )}
          {run.status === 'ready' && !run.sessionId && !canOpenChat && (
            <>
              <span className="auto-access">Access off</span>
              <button className="btn" type="button" onClick={onIntegrations}>
                Manage access
              </button>
            </>
          )}
          {onEdit && (
            <button className="btn" type="button" onClick={onEdit}>
              Edit automation
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
