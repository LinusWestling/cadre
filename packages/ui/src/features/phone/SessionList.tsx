import type { SessionSummary } from '@aieditor/shared';
import { useMemo, useState } from 'react';
import { useNow } from '../../design/hooks/useNow.ts';
import { Icon } from '../../design/Icon.tsx';
import { LoginNotices } from '../../domains/agents/LoginNotices.tsx';
import { useAutoResumeLabels, usePermissions, useSpawnRequests } from '../../domains/sessions/data.ts';
import { formatAgo } from '../../domains/sessions/list.ts';
import { useApp } from '../../state/app.tsx';
import { ChatHeader } from './ChatHeader.tsx';
import { useRepoSessions } from './data.ts';
import { agentsText, type HomeRow, homeSections, phoneStateDot, rowLine, scopeName } from './logic.ts';
import { NeedsYou } from './NeedsYou.tsx';
import type { PhoneNav } from './nav.ts';
import { ChatScopeSheet } from './sheets.tsx';

/**
 * ph-sessions: the chats. What needs you (answered right here), what works, what is finished; the rest is put
 * away. It starts with every project's chats; the selector on the left of the header narrows them to one.
 * Repository tasks are not pinned here: they belong to Plan.
 */
export function SessionList({ nav, onAccount }: { nav: PhoneNav; onAccount: () => void }) {
  const { repo, repos, labelOf } = useApp();
  const [scope, setScope] = useState<string | undefined>(undefined);
  const picked = scope ? repos.find((r) => r.id === scope) : undefined;
  const sessions = useRepoSessions(picked?.id);
  const perms = usePermissions();
  const spawns = useSpawnRequests();
  const resumes = useAutoResumeLabels(sessions);
  const now = useNow(30_000);
  const [showArch, setShowArch] = useState(false);
  const [picking, setPicking] = useState(false);
  const { home, asking } = useMemo(() => {
    const ids = new Set(sessions.map((s) => s.id));
    const asking = spawns.filter((r) => r.state !== 'queued' && ids.has(r.parentSessionId));
    return { asking, home: homeSections(sessions, perms, asking) };
  }, [sessions, perms, spawns]);
  const needsYou = home.asks.length + asking.length + home.needs.length > 0;
  const empty = !needsYou && !home.working.length && !home.finished.length;
  const rows = (list: HomeRow[]) =>
    list.map((r) => <Row key={r.s.id} row={r} resume={resumes.get(r.s.id)} now={now} nav={nav} />);

  return (
    <>
      <ChatHeader
        scope={scopeName(picked ? labelOf(picked) : undefined)}
        onScope={() => setPicking(true)}
        onPlan={nav.plan}
        onAccount={onAccount}
      />
      <div className="pbody">
        <div className="pscroll phome" data-testid="ph-sessions">
          <LoginNotices />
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
          disabled={!repo && !repos.some((r) => !r.hidden)}
          data-testid="ph-new-btn"
          aria-label="New session"
        >
          <span>Start something new…</span>
          <span className="pstart-plus">
            <Icon name="plus" size="l" />
          </span>
        </button>
      </div>
      {picking && <ChatScopeSheet scope={picked?.id} onPick={setScope} onClose={() => setPicking(false)} />}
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
