import type { AutomationInput, AutomationRun } from '@aieditor/shared';
import type { ComponentProps, ReactNode } from 'react';
import { Dot, Icon } from '../../../design/index.ts';
import { connectorBrand, displayTime, issueSource, runTitle, sourceName } from './model.ts';

const sourcePaths: Record<string, string> = {
  Sentry: 'M3 19h4a5 5 0 0 0-3-4l2-3a9 9 0 0 1 5 7h4A13 13 0 0 0 8 9l4-7 10 17h-4',
  GitHub:
    'M6 8v8m0-14a3 3 0 1 0 0 6 3 3 0 0 0 0-6M6 16a3 3 0 1 0 0 6 3 3 0 0 0 0-6M18 16a3 3 0 1 0 0 6 3 3 0 0 0 0-6M18 16V9q0-4-4-4h-2m3-3-3 3 3 3',
  PostHog: 'M3 20h18M5 16v-6m7 6V4m7 12V8',
  Slack: 'M9 3 6 21M18 3l-3 18M3 9h18M2 15h18',
  Discord: 'M3 18 5 6l5-2m4 0 5 2 2 12-5 2-1-3M3 18l5 2 1-3m-3-2q6 4 12 0M9 11v1m6-1v1',
};

export function SourceIcon({ source }: { source: AutomationInput['source'] }) {
  const name = source.kind === 'mcp' ? (connectorBrand(source.name) ?? 'MCP') : sourceName(source);
  const path = Object.hasOwn(sourcePaths, name) ? sourcePaths[name] : undefined;
  return path ? (
    <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
      <path d={path} />
    </svg>
  ) : (
    <Icon name={source.kind === 'none' ? 'clock' : 'link'} />
  );
}

export function SourceMark({ source }: { source: AutomationInput['source'] }) {
  const name = source.kind === 'mcp' ? (connectorBrand(source.name) ?? 'MCP') : sourceName(source);
  return (
    <span className="auto-mark" data-brand={Object.hasOwn(sourcePaths, name) ? name : undefined}>
      <SourceIcon source={source} />
    </span>
  );
}

export function Pick({ children, ...props }: ComponentProps<'select'>) {
  return (
    <span className="auto-pick">
      <select {...props}>{children}</select>
      <Icon name="cd" size="s" />
    </span>
  );
}

export function Back({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button className="btn ghost auto-back" type="button" onClick={onClick}>
      <Icon name="cl" />
      {children}
    </button>
  );
}

export function Cap({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="auto-cap">
      <h2>{children}</h2>
      {action}
    </div>
  );
}

export function Meta({
  icon,
  label,
  children,
}: {
  icon: string | ReactNode;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="auto-meta">
      <span>
        {typeof icon === 'string' ? <Icon name={icon} /> : icon}
        {label}
      </span>
      <div className="auto-value">{children}</div>
    </div>
  );
}

export function Identity({
  source,
  name,
  repo,
}: {
  source: AutomationInput['source'];
  name: ReactNode;
  repo: ReactNode;
}) {
  return (
    <div className="auto-identity">
      <SourceMark source={source} />
      <div className="grow">
        {name}
        <div className="auto-where">
          <Icon name="read" size="s" />
          {repo}
        </div>
      </div>
    </div>
  );
}

export function Upcoming({
  on,
  allowed,
  next,
  now,
}: {
  on: boolean;
  allowed: boolean;
  next: number | null;
  now: number;
}) {
  const active = on && allowed;
  return (
    <div className="auto-upcoming">
      <Dot tone={active ? 'run' : 'idle'} />
      {!allowed ? 'Access off' : on ? 'Next' : 'Paused'}
      {active && <b>{next && next > 0 ? displayTime(next, now) : '—'}</b>}
    </div>
  );
}

export function ResultMark({ run }: { run: AutomationRun }) {
  const failed = run.status === 'failed';
  return (
    <span className={failed ? 'auto-result failed' : 'auto-result'}>
      <Icon name={failed ? 'warn' : run.preview ? 'play' : 'check'} size="s" />
    </span>
  );
}

export function RunRows({
  runs,
  now,
  showJob,
  onOpen,
}: {
  runs: AutomationRun[];
  now: number;
  showJob?: boolean;
  onOpen: (run: AutomationRun) => void;
}) {
  return (
    <div className="auto-records">
      {runs.length === 0 && <p className="auto-empty">No runs yet</p>}
      {runs.map((run) => (
        <button className="bare auto-history" type="button" key={run.id} onClick={() => onOpen(run)}>
          <ResultMark run={run} />
          <span className="grow">
            {runTitle(run)}
            {showJob && <small>{run.job.name}</small>}
          </span>
          <small>{displayTime(run.at, now)}</small>
          <Icon name="cr" size="s" />
        </button>
      ))}
    </div>
  );
}

export function RunContext({ run, excerpt = false }: { run: AutomationRun; excerpt?: boolean }) {
  if (run.status === 'ready' && issueSource(run.job.source) && run.count > 0 && run.context) {
    const lines = run.context.split(/\r?\n/).filter((line) => line.trim());
    return (
      <ul className="auto-issues">
        {(excerpt ? lines.slice(0, 3) : lines).map((text, index) => {
          const issue = /^(\S+) · (.+)$/.exec(text);
          const title = issue?.[2];
          const affected = run.job.source.kind === 'sentry' && title ? / · (\d+ users)$/.exec(title) : null;
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: stored run context is immutable and lines can repeat
            <li key={index}>
              {issue ? (
                <>
                  <span className="auto-issue-key">{issue[1]}</span>
                  <span className="grow">{affected ? title?.slice(0, affected.index) : title}</span>
                  {affected && <small>{affected[1]}</small>}
                </>
              ) : (
                text
              )}
            </li>
          );
        })}
      </ul>
    );
  }
  if (run.context) return <p className={excerpt ? 'auto-context excerpt' : 'auto-context'}>{run.context}</p>;
  if (run.status === 'failed') return <p className="auto-context">Could not prepare this run.</p>;
  if (issueSource(run.job.source)) return <p className="auto-context">No open issues.</p>;
  if (run.job.source.kind === 'mcp') return <p className="auto-context">MCP tools are available in chat.</p>;
  return <p className="auto-context">Prompt only.</p>;
}
