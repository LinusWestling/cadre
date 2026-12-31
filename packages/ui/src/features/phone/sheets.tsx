import {
  type AgentBackendInfo,
  APP_NAME,
  type ApprovalMode,
  PROVIDERS,
  type ProviderId,
  type ProviderUsage,
  type SessionSummary,
  type SessionTask,
} from '@aieditor/shared';
import { type ReactNode, useMemo, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useNow } from '../../design/hooks/useNow.ts';
import { Icon } from '../../design/Icon.tsx';
import { Glyph } from '../../design/layout.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { Sheet } from '../../design/Sheet.tsx';
import { liveInSubtree } from '../../domains/sessions/archive.ts';
import { usePermissions, useSessions, useTaskArchive } from '../../domains/sessions/data.ts';
import { anchorPermissions } from '../../domains/sessions/lanes.ts';
import { agentLabel, countTitle } from '../../domains/sessions/list.ts';
import { MODE_ORDER, MODES } from '../../domains/sessions/logic.ts';
import { counterText, counterTone, groupByRepo, type RepoGroup } from '../../domains/sessions/repoGroups.ts';
import { taskRepo } from '../../domains/sessions/task.ts';
import { installedUsageRows } from '../../domains/usage/logic.ts';
import { UsageDetails } from '../../domains/usage/UsagePanel.tsx';
import { useApp } from '../../state/app.tsx';
import { listedRepos } from '../../state/repoLabel.ts';

/* The phone's bottom sheets: usage, approval mode, Yolo confirm, project, and a chat's "more". */

export function UsageSheet({
  usage,
  agents,
  activeProvider,
  sessionId,
  warnPct,
  onClose,
}: {
  usage: ProviderUsage[];
  agents: AgentBackendInfo[] | undefined;
  /** Of the chat it was opened from; the sessions page opens it without. */
  activeProvider?: ProviderId;
  sessionId?: string;
  warnPct: number;
  onClose: () => void;
}) {
  const now = useNow(1000);
  const upd =
    usage
      .map((u) => u.updatedAt)
      .sort()
      .pop() ?? '';
  const rows = installedUsageRows(agents, usage, warnPct);
  return (
    <Sheet
      title={
        <>
          Plan usage
          {upd && (
            <div className="t3 xs">
              Updated {Math.max(0, Math.round((now - new Date(upd).getTime()) / 1000))} s ago
            </div>
          )}
        </>
      }
      onClose={onClose}
      gap="var(--s2)"
      tall
      testId="ph-usage"
    >
      <UsageDetails
        rows={rows}
        activeProvider={activeProvider ?? rows[0]?.provider ?? 'claude'}
        {...(sessionId ? { sessionId } : {})}
        warnPct={warnPct}
        onNavigate={onClose}
      />
    </Sheet>
  );
}

export function ModeSheet({
  mode,
  provider,
  info,
  scope,
  note,
  onPick,
  onClose,
}: {
  mode: ApprovalMode;
  provider: ProviderId;
  info?: AgentBackendInfo | undefined;
  /** What the mode is for: "This session". */
  scope: string;
  note?: string | undefined;
  onPick: (m: ApprovalMode) => void;
  onClose: () => void;
}) {
  const label = PROVIDERS[provider].label;
  return (
    <Sheet
      title={
        <>
          Approval mode
          <div className="t3 xs">
            {scope} · {label}
          </div>
        </>
      }
      onClose={onClose}
      gap="2px"
      testId="ph-mode"
    >
      {MODE_ORDER.map((k) => {
        const map = info?.modes.find((m) => m.mode === k);
        const off = !!map && map.native === null;
        return (
          <button
            type="button"
            key={k}
            disabled={off}
            aria-pressed={k === mode}
            className={`mi psheet${k === mode ? ' on' : ''}${k === 'yolo' ? ' yolo' : ''}${off ? ' off' : ''}`}
            onClick={() => (k === mode ? onClose() : onPick(k))}
          >
            <Icon name={MODES[k].icon} size="s" />
            <div>
              <b className="sm">{MODES[k].label}</b>
              <div className="t3 xs">
                {off ? (map?.note ?? `${label} has no ${MODES[k].label.toLowerCase()} mode`) : MODES[k].desc}
              </div>
            </div>
            <span className="m">
              {k === mode && (
                <span className="acc">
                  <Icon name="check" size="s" />
                </span>
              )}
            </span>
          </button>
        );
      })}
      {note && <p className="t2 sm psheet-ft">{note}</p>}
      <div className="t3 xs psheet-ft">
        The default for new sessions is set on your computer, in Settings → Approvals.
      </div>
    </Sheet>
  );
}

/** One choice of a sheet's list: a name, a line about it, and a check mark on the current one. */
export function SheetRow({
  icon,
  title,
  text,
  on,
  danger,
  disabled,
  onClick,
  end,
  testId,
}: {
  icon: string;
  title: string;
  text?: string | undefined;
  on?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
  /** Shown last, at the right edge. */
  end?: ReactNode;
  testId?: string;
}) {
  return (
    <button
      type="button"
      className={`mi psheet${on ? ' on' : ''}${danger ? ' yolo' : ''}`}
      {...(on === undefined ? {} : { 'aria-pressed': on })}
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
    >
      <Icon name={icon} size="s" />
      <div className="min0">
        <b className="sm">{title}</b>
        {text && <div className="t3 xs">{text}</div>}
      </div>
      <span className="m">
        {on && (
          <span className="acc">
            <Icon name="check" size="s" />
          </span>
        )}
        {end}
      </span>
    </button>
  );
}

/** Active agents over all of a project's, as in the desktop sidebar; "0/0" for a project without any. */
function AgentCount({ group }: { group: RepoGroup | undefined }) {
  const g = group ?? { active: 0, sessions: [] };
  return (
    <span className={`psheet-n ${counterTone(group) ?? ''}`} data-testid="ph-repo-count">
      <span aria-hidden="true">
        <RollingNumber value={counterText(g)} />
      </span>
      <span className="vh">{countTitle(g.active, g.sessions.length)}</span>
    </span>
  );
}

/**
 * Which project's chats the sessions page shows; the first row is every project. It filters the chats only:
 * the active project (what a new session works in) and Plan's own filter stay as they are.
 */
export function ChatScopeSheet({
  scope,
  onPick,
  onClose,
}: {
  scope: string | undefined;
  onPick: (repoId: string | undefined) => void;
  onClose: () => void;
}) {
  const { repos, restoring, labelOf } = useApp();
  const listed = listedRepos(repos);
  const { list, loaded } = useSessions();
  const counts = useMemo(() => {
    const out = new Map<string, number>();
    for (const s of list) out.set(s.repoId, (out.get(s.repoId) ?? 0) + 1);
    return out;
  }, [list]);
  const pick = (repoId: string | undefined) => {
    onPick(repoId);
    onClose();
  };
  return (
    <Sheet title="Show chats from" onClose={onClose} gap="2px" testId="ph-chat-scope">
      <SheetRow
        icon="layers"
        title="All projects"
        on={scope === undefined}
        onClick={() => pick(undefined)}
        end={loaded ? <span className="psheet-n">{list.length}</span> : undefined}
        testId="ph-scope-all"
      />
      {listed.map((r) => (
        <SheetRow
          key={r.id}
          icon="folder"
          title={labelOf(r)}
          on={scope === r.id}
          onClick={() => pick(r.id)}
          end={loaded ? <span className="psheet-n">{counts.get(r.id) ?? 0}</span> : undefined}
          testId="ph-repo-row"
        />
      ))}
      {listed.length === 0 && !restoring && (
        <p className="t2 sm psheet-ft">Open a project on your computer first. It shows up here.</p>
      )}
      <p className="t2 sm psheet-ft">
        Filters the chats only. Plan's filter and the project a new session works in stay the same.
      </p>
    </Sheet>
  );
}

/** Which project the sessions page shows; on the new-session page also where the session works. */
export function RepoSheet({ onClose, children }: { onClose: () => void; children?: ReactNode }) {
  const { api, repo, repos, restoring, setRepo, labelOf } = useApp();
  const listed = listedRepos(repos);
  const { list, loaded } = useSessions();
  const requests = usePermissions();
  const groups = useMemo(() => {
    const anchored = anchorPermissions(requests, new Map(list.map((s) => [s.id, s])));
    const asking = new Set(anchored.map((p) => p.sessionId));
    return new Map(groupByRepo(list, repos, asking).map((g) => [g.repoId, g]));
  }, [list, repos, requests]);
  const [pick, busy] = useAction(async (repoId: string) => {
    if (repoId !== repo?.id) setRepo(await api.call('repo.get', { repoId }));
    if (!children) onClose();
  });
  return (
    <Sheet title="Project" onClose={onClose} gap="2px" testId="ph-repos">
      {listed.map((r) => (
        <SheetRow
          key={r.id}
          icon="folder"
          title={labelOf(r)}
          on={r.id === repo?.id}
          disabled={busy}
          onClick={() => void pick(r.id)}
          end={loaded && <AgentCount group={groups.get(r.id)} />}
          testId="ph-repo-row"
        />
      ))}
      {listed.length === 0 && !restoring && (
        <p className="t2 sm psheet-ft">Open a project on your computer first. It shows up here.</p>
      )}
      {children}
    </Sheet>
  );
}

/** The chat's "more": what the session is, its plan usage, and putting it away. */
export function SessionSheet({
  s,
  parent,
  where,
  onParent,
  onUsage,
  task,
  onTrack,
  onStop,
  onClose,
  onArchived,
}: {
  s: SessionSummary;
  parent: SessionSummary | undefined;
  /** "main checkout" or "wt/<name>". */
  where: string;
  onParent: () => void;
  onUsage: () => void;
  task: SessionTask | undefined;
  onTrack?: () => void;
  /** Absent when nothing runs. Also here because a request takes the composer's place, stop button and all. */
  onStop?: (() => void) | undefined;
  onClose: () => void;
  onArchived: () => void;
}) {
  const { api } = useApp();
  const { list } = useSessions();
  const [ask, setAsk] = useState(false);
  const taskArchive = useTaskArchive();
  const working = liveInSubtree(list, s).length;
  const [archive, busy] = useAction(async (archived: boolean) => {
    await api.call('session.archive', { sessionId: s.id, archived });
    if (archived) onArchived();
    else onClose();
  });
  if (ask)
    return (
      <Sheet title="Stop and archive?" onClose={() => setAsk(false)} testId="ph-archive-confirm">
        <div className="t2 sm">
          {working === 1
            ? 'It is still working. Archiving stops it; the chat is kept.'
            : `${working} sessions here are still working. Archiving stops them; the chats are kept.`}
        </div>
        <button
          type="button"
          className="btn lg block danger fillb"
          disabled={busy}
          onClick={() => void archive(true)}
        >
          Stop and archive
        </button>
        <button type="button" className="btn lg block ghost" onClick={() => setAsk(false)}>
          Cancel
        </button>
      </Sheet>
    );
  return (
    <Sheet
      title={
        <>
          <span className="psheet-t">{s.title}</span>
          <div className="t3 xs">
            {agentLabel(s)} · {where}
            {s.backend === 'claude-native' ? ' · native' : ''}
          </div>
        </>
      }
      onClose={onClose}
      gap="2px"
      testId="ph-session-menu"
    >
      {parent && (
        <SheetRow
          icon="hub"
          title="Open the session that started it"
          text={parent.title}
          onClick={onParent}
        />
      )}
      {task && (
        <SheetRow
          icon="archive"
          title="Archive task"
          text="Keeps all chats in this repository"
          disabled={taskArchive.busy}
          onClick={async () => {
            if (await taskArchive.archive(taskRepo(s), task.revision, task.id)) onClose();
          }}
          testId="ph-archive-task"
        />
      )}
      {onTrack && (
        <SheetRow
          icon="check"
          title="Link or create task"
          text="Or send /task in chat to ask your agent"
          onClick={onTrack}
          testId="ph-track-task"
        />
      )}
      <SheetRow icon="bolt" title="Plan usage" text="How much of your limits is left" onClick={onUsage} />
      {onStop && (
        <SheetRow
          icon="stop"
          title="Stop"
          text="Ends what it is doing now; you can go on after"
          onClick={onStop}
          testId="ph-menu-stop"
        />
      )}
      {s.origin !== 'subagent' &&
        (s.archived ? (
          <SheetRow
            icon="undo"
            title="Take out of the archive"
            disabled={busy}
            onClick={() => void archive(false)}
          />
        ) : (
          <SheetRow
            icon="archive"
            title="Archive chat"
            text="Puts it and its agents away; the chat is kept"
            disabled={busy}
            onClick={() => (working ? setAsk(true) : void archive(true))}
            testId="ph-archive"
          />
        ))}
    </Sheet>
  );
}

export function YoloSheet({
  provider,
  title,
  onConfirm,
  onCancel,
}: {
  provider: ProviderId;
  /** The session it is for; a new one has no name yet. */
  title?: string | undefined;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const label = PROVIDERS[provider].label;
  return (
    <Sheet
      title={
        <span className="row">
          <Glyph icon="bolt" tone="bad" size="l" />
          Turn on Yolo?
        </span>
      }
      onClose={onCancel}
      testId="ph-yolo-confirm"
    >
      <div className="t2 sm">
        In {title ? `“${title}”` : 'this session'}, {label} will edit files, run commands and use the network
        <b> without asking</b>. Changes to {APP_NAME} prompts still need your approval on the computer.
      </div>
      <div className="stack t2 xs gap-1h">
        <div className="row">
          <Icon name="undo" size="s" />
          Edits stay revertible on the desktop
        </div>
        <div className="row">
          <span className="bad-t">
            <Icon name="warn" size="s" />
          </span>
          Commands can’t be undone
        </div>
        <div className="row">
          <Icon name="hub" size="s" />
          Sub-sessions it starts run in Yolo too
        </div>
      </div>
      <button
        type="button"
        className="btn lg block danger fillb"
        onClick={onConfirm}
        data-testid="ph-yolo-on"
      >
        <Icon name="bolt" size="s" />
        Turn on Yolo
      </button>
      <button type="button" className="btn lg block ghost" onClick={onCancel}>
        Cancel
      </button>
    </Sheet>
  );
}
