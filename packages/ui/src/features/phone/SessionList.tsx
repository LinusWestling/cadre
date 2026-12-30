import type { SessionSummary } from '@aieditor/shared';
import { useMemo, useState } from 'react';
import { useNow } from '../../design/hooks/useNow.ts';
import { Icon } from '../../design/Icon.tsx';
import { useAgents } from '../../domains/agents/data.ts';
import { LoginNotices } from '../../domains/agents/LoginNotices.tsx';
import { RepoTaskPin } from '../../domains/sessions/components/TaskPin.tsx';
import {
  useAutoResumeLabels,
  usePermissions,
  useRepoTasks,
  useSpawnRequests,
} from '../../domains/sessions/data.ts';
import { formatAgo } from '../../domains/sessions/list.ts';
import { taskPinKey } from '../../domains/sessions/task.ts';
import { useUsage } from '../../domains/usage/data.ts';
import { highestWindow } from '../../domains/usage/logic.ts';
import { meterTone } from '../../domains/usage/statusbar.ts';
import { useApp } from '../../state/app.tsx';
import { useRepoSessions } from './data.ts';
import { agentsText, type HomeRow, homeSections, homeTasks, phoneStateDot, rowLine } from './logic.ts';
import { NeedsYou } from './NeedsYou.tsx';
import type { PhoneNav } from './nav.ts';
import { RepoSheet, UsageSheet } from './sheets.tsx';

/** ph-sessions: what needs you (answered right here), what works, what is finished; the rest is put away. */
export function SessionList({ nav }: { nav: PhoneNav }) {
  const { repo, labelOf } = useApp();
  const sessions = useRepoSessions();
  const { active, archived } = useRepoTasks();
  const pins = useMemo(
    () => homeTasks(repo?.id, sessions, active, archived),
    [repo?.id, sessions, active, archived],
  );
  const [showArchivedTasks, setShowArchivedTasks] = useState(false);
  const perms = usePermissions();
  const spawns = useSpawnRequests();
  const resumes = useAutoResumeLabels(sessions);
  const now = useNow(30_000);
  const [showArch, setShowArch] = useState(false);
  const [sheet, setSheet] = useState<'repo' | 'usage' | null>(null);
  const { home, asking } = useMemo(() => {
    const ids = new Set(sessions.map((s) => s.id));
    const asking = spawns.filter((r) => r.state !== 'queued' && ids.has(r.parentSessionId));
    return { asking, home: homeSections(sessions, perms, asking) };
  }, [sessions, perms, spawns]);
  const needsYou = home.asks.length + asking.length + home.needs.length > 0;
  const empty =
    !pins.active.length &&
    !pins.archived.length &&
    !needsYou &&
    !home.working.length &&
    !home.finished.length;
  const rows = (list: HomeRow[]) =>
    list.map((r) => <Row key={r.s.id} row={r} resume={resumes.get(r.s.id)} now={now} nav={nav} />);

  return (
    <>
      <header className="phome-h">
        <div className="grow min0">
          <h1>Sessions</h1>
          <button
            type="button"
            className="prepo"
            onClick={() => setSheet('repo')}
            aria-label={`Project: ${repo ? labelOf(repo) : 'none'}. Change it`}
            data-testid="ph-repo"
          >
            <span className="ell">{repo ? labelOf(repo) : 'No project'}</span>
            <Icon name="cd" size="s" />
          </button>
        </div>
        <UsagePill onOpen={() => setSheet('usage')} />
        <button type="button" className="pround" onClick={() => nav.notes()} aria-label="Notes">
          <Icon name="notes" size="l" />
        </button>
        <button
          type="button"
          className="pround"
          onClick={nav.profile}
          aria-label="Account"
          data-testid="ph-me"
        >
          <Icon name="user" size="l" />
        </button>
      </header>
      <div className="pbody">
        <div className="pscroll phome" data-testid="ph-sessions">
          <LoginNotices />
          {pins.active.map(({ repoId, task, chatId }) => (
            <RepoTaskPin
              key={taskPinKey(repoId, task)}
              phone
              repoId={repoId}
              task={task}
              archived={false}
              onOpen={chatId ? () => nav.task(chatId) : undefined}
            />
          ))}
          {needsYou && (
            <section aria-label="Needs you">
              <h2 className="need">Needs you</h2>
              <NeedsYou asks={home.asks} asking={asking} sessions={sessions} now={now} nav={nav} />
              {rows(home.needs)}
            </section>
          )}
          {home.working.length > 0 && (
            <section aria-label="Working">
              <h2>Working</h2>
              {rows(home.working)}
            </section>
          )}
          {home.finished.length > 0 && (
            <section aria-label="Finished">
              <h2>Finished</h2>
              {rows(home.finished)}
            </section>
          )}
          {empty && (
            <div className="pempty">
              <b>Nothing here yet</b>
              <span>Start a session below. You get asked here when it needs you.</span>
            </div>
          )}
          {pins.archived.length > 0 && (
            <section aria-label="Archived tasks">
              <button
                type="button"
                className="pfold-h"
                aria-expanded={showArchivedTasks}
                onClick={() => setShowArchivedTasks(!showArchivedTasks)}
                data-testid="ph-archived-tasks"
              >
                Archived tasks ({pins.archived.length})
                <Icon name={showArchivedTasks ? 'cu' : 'cd'} size="s" />
              </button>
              {showArchivedTasks &&
                pins.archived.map(({ repoId, task }) => (
                  <RepoTaskPin
                    key={`${repoId}:${task.revision}`}
                    phone
                    repoId={repoId}
                    task={task}
                    archived
                  />
                ))}
            </section>
          )}
          {home.archived.length > 0 && (
            <section aria-label="Archived chats">
              <button
                type="button"
                className="pfold-h"
                aria-expanded={showArch}
                onClick={() => setShowArch(!showArch)}
                data-testid="ph-archived"
              >
                Archived chats ({home.archived.length})
                <Icon name={showArch ? 'cu' : 'cd'} size="s" />
              </button>
              {showArch &&
                home.archived.map((s) => (
                  <Row
                    key={s.id}
                    row={{ s, agents: { active: 0, total: 0, waiting: 0, paused: 0 } }}
                    now={now}
                    nav={nav}
                  />
                ))}
            </section>
          )}
        </div>
      </div>
      <div className="pstart">
        <button
          type="button"
          onClick={() => nav.newSession()}
          disabled={!repo}
          data-testid="ph-new-btn"
          aria-label="New session"
        >
          <span>Start something new…</span>
          <span className="pstart-plus">
            <Icon name="plus" size="l" />
          </span>
        </button>
      </div>
      {sheet === 'repo' && <RepoSheet onClose={() => setSheet(null)} />}
      {sheet === 'usage' && <HomeUsage onClose={() => setSheet(null)} />}
    </>
  );
}

function Row({
  row: { s, agents },
  resume,
  now,
  nav,
}: {
  row: HomeRow;
  resume?: string | undefined;
  now: number;
  nav: PhoneNav;
}) {
  const line = rowLine(s);
  const kids = agentsText(agents);
  const tone = resume ? 'need' : line.cls;
  return (
    <button
      type="button"
      className="pses"
      onClick={(e) =>
        nav.chat(
          s.id,
          false,
          e.detail ? e.currentTarget.querySelector('b')?.getBoundingClientRect() : undefined,
        )
      }
      data-testid="ph-session-row"
    >
      <span className={`dot ${rowDot(s, agents)}`} aria-hidden="true" />
      <span className="pses-b">
        <span className="pses-t">
          <b className="ell">{s.title}</b>
          <span>{formatAgo(s.updatedAt, now)}</span>
        </span>
        <span className={`ell pses-l${tone ? ` ${tone}` : ''}`}>{resume ?? line.text}</span>
        {kids && (
          <span
            className={`pses-a${agents.waiting || !agents.active ? ' need' : ''}`}
            data-testid="ph-agents"
          >
            <span className="pticks" aria-hidden="true">
              {Array.from({ length: Math.min(agents.total, 6) }, (_, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: marks without identity
                <i key={i} className={i < (agents.active || agents.paused) ? 'on' : ''} />
              ))}
            </span>
            {kids}
          </span>
        )}
      </span>
    </button>
  );
}

/** A session whose agents still work is at work itself, whatever its own turn says. */
const rowDot = (s: SessionSummary, agents: HomeRow['agents']): string =>
  agents.active > 0 && s.state !== 'error'
    ? 'run'
    : agents.waiting > 0 && s.state !== 'error'
      ? phoneStateDot('waiting', false)
      : agents.paused > 0 && s.state !== 'error'
        ? phoneStateDot('paused', false)
        : s.archived
          ? 'idle'
          : phoneStateDot(s.state, false);

function UsagePill({ onOpen }: { onOpen: () => void }) {
  const { usage, settings } = useUsage();
  // The fullest window of every plan: the one that stops you first.
  const top = usage
    .filter((u) => u.available)
    .flatMap((u) => highestWindow(u) ?? [])
    .sort((a, b) => (b.usedPct ?? 0) - (a.usedPct ?? 0))[0];
  const pct = top?.usedPct ?? null;
  const tone = meterTone(pct, settings?.usageWarnPct ?? 90);
  const shown = pct === null ? null : Math.round(Math.min(100, pct));
  return (
    <button
      type="button"
      className={`pusage ${tone}`}
      onClick={onOpen}
      aria-label={shown === null ? 'Plan usage' : `Plan usage: ${shown} percent of ${top?.label}`}
      data-testid="ph-usage-row"
    >
      <svg aria-hidden="true" viewBox="0 0 18 18">
        <circle cx="9" cy="9" r="7" />
        <circle cx="9" cy="9" r="7" pathLength="100" strokeDasharray={`${shown ?? 0} 100`} />
      </svg>
      {shown === null ? 'Usage' : `${shown}%`}
    </button>
  );
}

function HomeUsage({ onClose }: { onClose: () => void }) {
  const { usage, settings } = useUsage();
  const { agents } = useAgents();
  return (
    <UsageSheet usage={usage} agents={agents} warnPct={settings?.usageWarnPct ?? 90} onClose={onClose} />
  );
}
