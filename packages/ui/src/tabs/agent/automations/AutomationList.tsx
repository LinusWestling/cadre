import {
  type Automation,
  type AutomationRun,
  type Connector,
  cadence,
  type SessionSummary,
} from '@aieditor/shared';
import { useLayoutEffect, useRef } from 'react';
import { Icon, Toggle } from '../../../design/index.ts';
import { type Origin, reducedMotion, settle } from '../../../design/motion.ts';
import { IntegrationMark } from '../../../domains/connectors/IntegrationMark.tsx';
import { displayTime, runStatus, untilTime } from './model.ts';
import { StatusMark } from './parts.tsx';

/** A new automation on its way to its row: the box it was written in, or its name from the opening. */
export interface Arrival {
  id: string;
  from: Origin;
  how: 'fold' | 'title';
}

function foldInto(row: Element, from: Origin) {
  const to = row.getBoundingClientRect();
  const box = document.createElement('div');
  box.className = 'auto-fold';
  document.body.append(box);
  const at = (r: Origin) => ({
    transform: `translate(${r.left}px,${r.top}px)`,
    width: `${r.width}px`,
    height: `${r.height}px`,
  });
  const motion = box.animate(
    [
      { ...at(from), opacity: 1 },
      { ...at(to), opacity: 0.9, offset: 0.8 },
      { ...at(to), opacity: 0 },
    ],
    { duration: 340, easing: settle },
  );
  motion.onfinish = () => box.remove();
  return () => {
    motion.cancel();
    box.remove();
  };
}

/** The name leaves the opening for its place in the list, so the user sees where it lives. */
function flyTitle(name: Element, from: Origin) {
  const to = name.getBoundingClientRect();
  const x = from.left + from.width / 2 - to.left - to.width / 2;
  const motion = name.animate(
    [{ transform: `translate(${x}px,${from.top - to.top}px) scale(1.3)` }, { transform: 'none' }],
    { duration: 520, easing: 'cubic-bezier(.3,.8,.2,1)' },
  );
  return () => motion.cancel();
}

export function AutomationList({
  jobs,
  repos,
  runs,
  sessions,
  connectors,
  now,
  arrival,
  on,
  onFlip,
  onOpen,
  onOpenSession,
  onNew,
}: {
  jobs: readonly Automation[];
  repos: readonly { id: string; label: string }[];
  runs: readonly AutomationRun[];
  sessions: readonly SessionSummary[];
  connectors: readonly Connector[] | undefined;
  now: number;
  arrival: Arrival | undefined;
  on: (job: Automation) => boolean;
  onFlip: (job: Automation, enabled: boolean) => void;
  onOpen: (id: string) => void;
  onOpenSession: (id: string) => void;
  onNew: () => void;
}) {
  const arrived = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = arrived.current;
    if (!row || !arrival) return;
    row.scrollIntoView({ block: 'nearest' });
    row.querySelector('button')?.focus({ preventScroll: true });
    const name = row.querySelector('b');
    if (reducedMotion() || !name?.animate) return;
    return arrival.how === 'fold' ? foldInto(row, arrival.from) : flyTitle(name, arrival.from);
  }, [arrival]);

  const last = new Map<string, AutomationRun>();
  for (const run of runs) if (run.at > (last.get(run.automationId)?.at ?? 0)) last.set(run.automationId, run);

  const latest = (job: Automation, run: AutomationRun) => {
    const status = runStatus(run, sessions);
    const { sessionId } = status;
    const details = (
      <span className="auto-result">
        <StatusMark status={status} />
        <small>{displayTime(run.at, now)}</small>
      </span>
    );
    if (!sessionId) return details;
    return (
      <button type="button" className="bare auto-session" onClick={() => onOpenSession(sessionId)}>
        <span className="vh">Open session for {job.name}, </span>
        {details}
        <Icon name="cr" size="s" />
      </button>
    );
  };

  return (
    <div className="auto-wrap">
      <div className="auto-head">
        <h1 className="grow">Automations</h1>
        <button type="button" className="btn pri" onClick={onNew}>
          <Icon name="plus" />
          New
        </button>
      </div>
      {repos
        .map((repo) => ({ ...repo, jobs: jobs.filter((job) => job.repoId === repo.id) }))
        .filter((repo) => repo.jobs.length)
        .map((repo) => (
          <section key={repo.id} aria-label={repo.label}>
            <h2>{repo.label}</h2>
            <div className="auto-rows">
              {repo.jobs.map((job) => {
                const run = last.get(job.id);
                const enabled = on(job);
                const next = enabled ? `Next ${untilTime(job.nextAt, now)}` : 'Paused';
                return (
                  <div
                    key={job.id}
                    ref={arrival?.id === job.id ? arrived : undefined}
                    className="auto-row"
                    data-off={!enabled || undefined}
                    data-new={arrival?.id === job.id || undefined}
                    data-testid={`automation-${job.id}`}
                  >
                    <button type="button" className="bare auto-open" onClick={() => onOpen(job.id)}>
                      <IntegrationMark name={job.integration} connectors={connectors} />
                      <span className="min0">
                        <b>{job.name}</b>
                        <small>
                          {cadence(job.schedule)} · {next}
                        </small>
                      </span>
                    </button>
                    {run && latest(job, run)}
                    <Toggle label={job.name} on={enabled} onChange={(enabled) => onFlip(job, enabled)} />
                  </div>
                );
              })}
            </div>
          </section>
        ))}
    </div>
  );
}
