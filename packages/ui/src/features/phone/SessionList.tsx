import {
  type PermissionRequest,
  PROVIDERS,
  type ProviderId,
  type SessionSummary,
  type SpawnRequest,
} from '@aieditor/shared';
import { useMemo, useState } from 'react';
import { Avatar, Icon } from '../../design/Icon.tsx';
import { Empty } from '../../design/layout.tsx';
import { groupArchived } from '../../domains/sessions/archive.ts';
import { useAutoResumeLabels } from '../../domains/sessions/data.ts';
import { childKind, statusText } from '../../domains/sessions/list.ts';
import { treeOrder } from '../../domains/sessions/logic.ts';
import { useUsage } from '../../domains/usage/data.ts';
import { ProviderUsageRows } from '../../domains/usage/ProviderUsageRows.tsx';
import { phoneStateDot } from './logic.ts';
import type { PhoneNav } from './PhoneMain.tsx';

/* ph-sessions: what needs you, the usage row, then the session tree (archived ones folded away). */

export function SessionList({
  sessions,
  perms,
  spawns,
  nav,
}: {
  sessions: SessionSummary[];
  perms: PermissionRequest[];
  spawns: SpawnRequest[];
  nav: PhoneNav;
}) {
  const asking = spawns.filter((r) => r.state !== 'queued');
  const waiting = new Set([...perms.map((p) => p.sessionId), ...asking.map((r) => r.parentSessionId)]);
  const autoResumes = useAutoResumeLabels(sessions);
  // Archived sessions (the hub puts finished children and sub-agents away) stay out of the tree.
  const { rows, archRows } = useMemo(() => {
    const { active, archived } = groupArchived(sessions);
    return { rows: treeOrder(active), archRows: treeOrder(archived) };
  }, [sessions]);
  const [showArch, setShowArch] = useState(false);

  return (
    <div className="pscroll psessions" data-testid="ph-sessions">
      {perms.length + asking.length > 0 && (
        <NeedsYou sessions={sessions} perms={perms} asking={asking} nav={nav} />
      )}
      <UsageRow />
      <div className="psession-list">
        {[...rows, ...(showArch ? archRows : [])].map(({ s, depth }) => {
          const w = waiting.has(s.id);
          const status = statusText(s, w);
          const resume = autoResumes.get(s.id);
          const statusCls = resume ? 'need' : status.cls;
          return (
            <button
              type="button"
              key={s.id}
              className="prow psession-row"
              style={{ paddingLeft: 12 + Math.min(depth, 3) * 14 }}
              onClick={() => nav.chat(s.id)}
              data-testid="ph-session-row"
            >
              <span className={`dot ${phoneStateDot(s.state, w)}`} />
              <Avatar provider={s.provider} size="l" />
              <div className="min0">
                <div className="tt ell">{s.title}</div>
                <div
                  className={`st ell${statusCls === 'need' ? ' acc' : statusCls === 'bad' ? ' bad-t' : ''}`}
                >
                  {s.parentId && <span className={`sx-kind ${childKind(s)}`}>{childKind(s)}</span>}
                  {resume ?? status.text}
                  {s.backend === 'claude-native' ? ' · native' : ''}
                </div>
              </div>
              <Icon name="cr" />
            </button>
          );
        })}
      </div>
      {archRows.length > 0 && (
        <button
          type="button"
          className="btn ghost sm parch"
          aria-expanded={showArch}
          onClick={() => setShowArch(!showArch)}
          data-testid="ph-archived"
        >
          <Icon name={showArch ? 'cu' : 'cd'} size="s" />
          {showArch ? 'Hide archived' : `Archived (${archRows.length})`}
        </button>
      )}
      {!rows.length && !archRows.length && (
        <div className="psessions-empty">
          <Empty title="No sessions yet">Use the + button to start a session.</Empty>
        </div>
      )}
    </div>
  );
}

/** Pending permission requests and spawn requests, each opening the session that asks. */
function NeedsYou({
  sessions,
  perms,
  asking,
  nav,
}: {
  sessions: SessionSummary[];
  perms: PermissionRequest[];
  asking: SpawnRequest[];
  nav: PhoneNav;
}) {
  const title = (id: string) => sessions.find((s) => s.id === id)?.title ?? 'Session';
  const prov = (id: string): ProviderId => sessions.find((s) => s.id === id)?.provider ?? 'claude';
  const head = (id: string) => (
    <div className="h">
      <span className="dot wait" />
      <Avatar provider={prov(id)} size="s" />
      <span className="ttl">{title(id)}</span>
    </div>
  );
  return (
    <>
      <h2 className="pinbox-title">Needs you</h2>
      <div className="pinbox">
        {perms.map((p) => (
          <button type="button" key={p.id} className="tc ask" onClick={() => nav.chat(p.sessionId)}>
            {head(p.sessionId)}
            {p.detail.command ? (
              <div className="cmd">{p.detail.command}</div>
            ) : (
              <div className="bd sm t2">{p.title}</div>
            )}
          </button>
        ))}
        {asking.map((r) => (
          <button type="button" key={r.id} className="tc ask" onClick={() => nav.chat(r.parentSessionId)}>
            {head(r.parentSessionId)}
            <div className="bd sm t2">
              Wants to start a {PROVIDERS[r.provider].label} session: {r.title}
            </div>
          </button>
        ))}
      </div>
    </>
  );
}

function UsageRow() {
  const { usage, settings } = useUsage();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="bare pusage"
        aria-expanded={open}
        data-testid="ph-usage-row"
        onClick={() => setOpen(!open)}
      >
        <Icon name="bolt" />
        <span>Usage limits</span>
        <span className="sp" />
        <Icon name={open ? 'cu' : 'cd'} />
      </button>
      {open && <ProviderUsageRows usage={usage} warnAt={settings?.usageWarnPct ?? 90} />}
    </>
  );
}
