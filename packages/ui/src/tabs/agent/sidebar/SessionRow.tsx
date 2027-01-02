import type { AgentBackendInfo, BackendId, PermissionRequest, SessionSummary } from '@aieditor/shared';
import { useId, useLayoutEffect, useRef } from 'react';
import { Icon } from '../../../design/Icon.tsx';
import { reducedMotion, settle, useFoldMotion } from '../../../design/motion.ts';
import { RollingNumber } from '../../../design/RollingNumber.tsx';
import { finishedChildren } from '../../../domains/sessions/archive.ts';
import { turnFinished } from '../../../domains/sessions/attention.ts';
import {
  agentParts,
  below,
  countTitle,
  filesChangedText,
  formatAgo,
  keeps,
  matchesFilter,
  parentActivity,
  permissionLine,
  statusText,
  subCounts,
  type Tone,
  type Tree,
  toneOf,
} from '../../../domains/sessions/list.ts';
import { isQuestionRequest } from '../../../domains/sessions/logic.ts';
import { canArchive, isSubagent } from '../../../domains/sessions/subagents.ts';
import { chatKey } from './archiveList.ts';
import { shouldAnimateChildren } from './childMotion.ts';
import { ChildHistory, FinishedFold, InlineAsk, RetrySession, RowCommand } from './RowParts.tsx';

/** What every row reads from the sidebar: the data, the user's folds and filter, and what a row can do. */
export interface RowEnv {
  /** All sessions, also those without a row. */
  every: SessionSummary[];
  handoffs: ReadonlySet<string>;
  ranks: ReadonlyMap<string, { rank: number }>;
  byBackend: ReadonlyMap<BackendId, AgentBackendInfo>;
  selected: string | null;
  /** Permissions anchored to the row that represents their session. */
  perms: PermissionRequest[];
  /** Original permission owners, required to offer inline answers. */
  requests: ReadonlyMap<string, PermissionRequest>;
  /** Tool and spawn approvals in arrival order. Only tool requests support inline answers. */
  approvals: readonly Pick<PermissionRequest, 'sessionId' | 'createdAt'>[];
  permSet: ReadonlySet<string>;
  byId: ReadonlyMap<string, SessionSummary>;
  autoResumes: ReadonlyMap<string, string>;
  /** Tags for sessions that share a title (`sameTitleTags`). */
  tags: ReadonlyMap<string, string>;
  now: number;
  /** Active filter text, lower-cased ('' = none). */
  q: string;
  repoName: ReadonlyMap<string, string>;
  /** Does this parent's row show its children? (The user's fold; the selection never forces it.) */
  kidsOpen: (id: string) => boolean;
  /** Does this parent's "finished" fold show its sessions? */
  finOpen: (id: string) => boolean;
  /** Fold or unfold a parent's children; no `open` flips it. */
  toggleKids: (id: string, open?: boolean) => void;
  toggleFinished: (id: string) => void;
  onSelect: (id: string) => void;
  onPress: (id: string) => void;
  onCancelPress: () => void;
  reviewApproval: (id: string) => void;
  onArchive: (s: SessionSummary) => void;
  onUnarchive: (s: SessionSummary) => void;
  /** Delete archived sessions for good (the caller confirms). */
  onDelete: (ids: string[]) => void;
  /** Archived sessions ticked for deletion; null when not selecting. */
  picked: ReadonlySet<string> | null;
  togglePick: (id: string) => void;
  /** Sessions being archived now. */
  leaving: ReadonlySet<string>;
  onArchiveFinished: (parent: SessionSummary, children: SessionSummary[]) => void;
  /** Open the row menu for `s` at a screen point. */
  openMenu: (s: SessionSummary, finished: SessionSummary[], x: number, y: number) => void;
}

const NO_COUNTS: ReturnType<typeof subCounts> = {
  total: 0,
  active: 0,
  waiting: 0,
  stopping: 0,
  working: 0,
  needs: false,
  kinds: '',
  activeKinds: '',
  stoppingKinds: '',
};

function cardStatus(
  s: SessionSummary,
  tone: Tone,
  perm: PermissionRequest | undefined,
  rank: number | undefined,
) {
  if (s.archived) return { tone: 'idle', label: 'Archived', icon: 'archive' };
  if (perm)
    return isQuestionRequest(perm)
      ? { tone: 'need', label: 'Question', icon: 'help' }
      : { tone: 'need', label: 'Needs approval', icon: 'shield' };
  if (
    s.state === 'error' ||
    s.state === 'stopped' ||
    ((s.state === 'idle' || s.state === 'done') && s.statusLine === 'stopped')
  )
    return {
      tone: 'bad',
      label: 'Stopped',
      icon: 'stop',
      canRetry: !s.parentId && (s.state === 'error' || s.state === 'stopped'),
    };
  if (s.state === 'paused') return { tone: 'need', label: 'Paused', icon: 'clock' };
  if (tone === 'need') return { tone: 'need', label: 'Needs you', icon: 'warn' };
  if (tone === 'run') return { tone: 'run', label: 'Active', icon: 'play' };
  if (rank === 1) return { tone: 'ready', label: 'Ready', icon: 'check' };
  return { tone: 'idle', label: 'Inactive', icon: 'commit' };
}

/** One session at any depth in the tree, with its visible children below it. */
export function SessionRow({
  env,
  tree: t,
  s,
  depth,
  inArchive,
  matchedAbove,
}: {
  env: RowEnv;
  tree: Tree;
  s: SessionSummary;
  depth: number;
  inArchive: boolean;
  /** An ancestor matched the filter, so all its children show. */
  matchedAbove: boolean;
}) {
  const { selected, perms, permSet, byId, now, q } = env;
  const kid = depth > 0;
  const waiting = permSet.has(s.id);
  const perm = waiting ? perms.find((p) => p.sessionId === s.id) : undefined;
  const parent = s.parentId ? byId.get(s.parentId) : undefined;
  const all = t.kids.get(s.id) ?? [];
  const counts = inArchive ? NO_COUNTS : subCounts(t, s.id, permSet);
  const descendants = inArchive ? [] : below(t, s.id);
  const folds = descendants.length > 0;
  const pickRef = useRef<HTMLButtonElement>(null);
  const kidsId = useId();
  const metaId = useId();
  const statusId = useId();
  const fin = inArchive || s.archived || !all.length ? [] : finishedChildren(env.every, s.id);
  const finSet = new Set(fin.map((c) => c.id));
  const finOpen = q !== '' || env.finOpen(s.id);
  const foldedKids = folds && !env.kidsOpen(s.id);
  const selfMatch = matchesFilter(s, q);
  const shownKids = foldedKids
    ? []
    : all.filter((c) => {
        if (!inArchive && finSet.has(c.id) && !finOpen) return false;
        if (!q) return true;
        return selfMatch || matchedAbove || keeps(t, c, q);
      });
  const pa = inArchive ? null : parentActivity(s, counts);
  const tone: Tone = waiting ? 'need' : (pa?.tone ?? toneOf(s, waiting));
  const sub = statusText(s, waiting, parent);
  const rank = env.ranks.get(s.id)?.rank;
  const spawn = !s.archived && waiting && !perm;
  const leaving = env.leaving.has(s.id) && !s.archived;
  const status = leaving
    ? { tone: 'idle', label: 'Archiving…', icon: 'archive', canRetry: false }
    : spawn
      ? { tone: 'need', label: 'Needs approval', icon: 'shield', canRetry: false }
      : cardStatus(s, tone, perm, rank);
  const on = s.id === selected;
  const hiddenSelection = foldedKids && descendants.some((c) => c.id === selected);
  const hiddenIds = new Set(foldedKids ? descendants.map((c) => c.id) : []);
  const hiddenApprovals = new Set(
    env.approvals.filter((p) => hiddenIds.has(p.sessionId)).map((p) => p.sessionId),
  );
  const approvalId = hiddenApprovals.values().next().value;
  const backend = env.byBackend.get(s.backend);
  const parts = agentParts(s, backend?.models);
  // A sub-agent's CLI may not say what it runs at. The agent's default would be a guess.
  const agent = isSubagent(s);
  const effort = parts.effort ?? (agent ? undefined : backend?.defaultEffort);
  const kind =
    s.agentType && !['general-purpose', 'Sub-agent'].includes(s.agentType) ? s.agentType : undefined;
  const title = [s.title, env.tags.get(s.id), kind].filter(Boolean).join(' · ');
  const request = perm && env.requests.get(perm.id);
  const ask =
    !s.archived &&
    (kid || on) &&
    request?.sessionId === s.id &&
    request.detail.tool !== 'switch_mode' &&
    !isQuestionRequest(request)
      ? request
      : undefined;
  const hist = on && kid ? (s.recent ?? []).slice(0, -1).reverse().slice(0, 4) : [];
  const more = on && kid ? Math.max(0, (s.toolCount ?? 0) - 1 - hist.length) : 0;
  const open = (x: number, y: number) => env.openMenu(s, fin, x, y);
  const picking = inArchive && env.picked !== null;
  const isPicked = picking && !!env.picked?.has(chatKey(s.id));
  const select = () => (picking ? env.togglePick(chatKey(s.id)) : env.onSelect(s.id));
  const archiveToggle = () => {
    if (leaving) return;
    if (s.archived) env.onUnarchive(s);
    else if (canArchive(s)) env.onArchive(s);
  };

  // Running or selected rows show their last two commands (current with a timer, then the one before with its outcome).
  const roomy = !s.archived && (tone === 'run' || tone === 'need' || on);
  const shown = perm ? [] : (s.recent ?? []).slice(-(roomy ? 2 : 1)).reverse();
  const second = (() => {
    if (leaving) return null;
    if (s.archived) return env.repoName.get(s.repoId) ?? 'Unknown repository';
    const resume = env.autoResumes.get(s.id);
    if (resume) return resume;
    if (spawn) return 'Start a sub-session';
    if (pa && !perm) return pa.text;
    if (s.statusLine === 'stopping') return sub.text;
    if (perm) return permissionLine(perm, false);
    if (status.tone === 'bad') return sub.text.toLowerCase() === 'stopped' ? null : sub.text;
    if (s.background && turnFinished(s)) return sub.text;
    if (env.handoffs.has(s.id) && turnFinished(s) && tone === '')
      return `Handed off · ${filesChangedText(s.changes?.files)}`;
    if (s.state === 'idle' && !s.statusLine && !s.inactiveAt && !s.changes?.files)
      return 'Ready for a prompt';
    if (turnFinished(s) && (!s.statusLine || /^(done|idle|your turn)$/i.test(s.statusLine)))
      return filesChangedText(s.changes?.files);
    if ((kid || tone === 'run') && shown.length > 0)
      return shown.map((c, i) => <RowCommand key={c.id} s={s} c={c} prev={i > 0} now={now} />);
    return sub.text.toLowerCase() === status.label.toLowerCase() ? null : sub.text;
  })();
  const showFold = fin.length > 0 && !foldedKids && q === '';

  const foldMotion = useFoldMotion(foldedKids);
  const animateChildren = useRef(false);
  useLayoutEffect(() => {
    const animate = animateChildren.current;
    animateChildren.current = false;
    if (!animate || foldedKids || reducedMotion()) return;
    const group = foldMotion.node.current?.querySelector<HTMLElement>(':scope > .sx-kids');
    const effects = Array.from(group?.children ?? [])
      .slice(0, 12)
      .filter((child) => typeof (child as HTMLElement).animate === 'function')
      .map((child, index) =>
        (child as HTMLElement).animate(
          [
            { opacity: 0, transform: 'translate(-12px,-6px)' },
            { opacity: 1, transform: 'translateY(0)' },
          ],
          { duration: 240, delay: Math.min(index, 6) * 35, easing: settle, fill: 'backwards' },
        ),
      );
    return () => {
      effects.forEach((effect) => {
        effect.cancel();
      });
    };
  }, [foldedKids, foldMotion.node]);
  return (
    <div
      ref={foldMotion.node}
      className={`sx-node${foldedKids ? ' folded' : ''}${foldedKids && descendants.length > 1 ? ' multi' : ''}`}
      role="none"
    >
      <div
        className={`sx-row t-${status.tone}${kid ? ' kid' : ''}${on ? ' on' : ''}${leaving ? ' leaving' : ''}`}
        role="none"
      >
        <div className="sx-l1">
          <button
            type="button"
            role="treeitem"
            aria-level={depth + 1}
            aria-selected={picking ? isPicked : on}
            aria-expanded={folds ? !foldedKids : undefined}
            aria-controls={folds ? kidsId : undefined}
            aria-describedby={`${metaId} ${statusId}`}
            className="sx-pick"
            ref={pickRef}
            onPointerDown={(e) => {
              if (!picking && !on && e.button === 0 && e.isPrimary) env.onPress(s.id);
            }}
            onPointerCancel={env.onCancelPress}
            onPointerLeave={env.onCancelPress}
            onClick={select}
            onContextMenu={(e) => {
              e.preventDefault();
              open(e.clientX, e.clientY);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                const r = e.currentTarget.getBoundingClientRect();
                e.preventDefault();
                open(r.left + 24, r.bottom);
              } else if (e.key === 'Delete' && !e.metaKey && !e.ctrlKey && !e.altKey) {
                e.preventDefault();
                if (picking) env.togglePick(chatKey(s.id));
                else archiveToggle();
              } else if (e.key === 'ArrowRight' && folds && foldedKids) {
                e.preventDefault();
                env.toggleKids(s.id, true);
              } else if (e.key === 'ArrowLeft' && folds && !foldedKids) {
                e.preventDefault();
                env.toggleKids(s.id, false);
              }
            }}
            aria-keyshortcuts={folds ? 'Delete ArrowLeft ArrowRight' : 'Delete'}
            data-testid="session-row"
            data-session-id={s.id}
            data-picked={picking ? String(isPicked) : undefined}
            data-archived={s.archived ? 'true' : undefined}
            data-child={kid ? 'true' : undefined}
            title={title}
          >
            {picking && <span className={`chk${isPicked ? ' on' : ''}`} aria-hidden="true" />}
            {s.title}
          </button>
          <span className="sx-r">{formatAgo(s.updatedAt, now)}</span>
        </div>
        <div className="sx-meta">
          <span className="sx-ag" id={metaId}>
            <span>{parts.model}</span>
            {(effort || !agent) && (
              <span className="sx-effort">
                <span aria-hidden="true"> · </span>
                {effort ? (
                  <>
                    <span className="vh">Effort </span>
                    {effort}
                  </>
                ) : backend && !backend.efforts?.length ? (
                  'No effort setting'
                ) : (
                  'Default effort'
                )}
              </span>
            )}
          </span>
          {!s.archived &&
            (counts.total > 0 ? (
              <button
                type="button"
                className={`sx-count${counts.needs ? ' need' : counts.active > 0 ? ' act' : ''}${hiddenSelection ? ' current' : ''}`}
                title={countTitle(counts.active, counts.total, counts.kinds)}
                aria-label={`${foldedKids ? 'Expand' : 'Collapse'} children for ${s.title}, ${countTitle(counts.active, counts.total, counts.kinds)}${hiddenSelection ? ', contains selected session' : ''}`}
                aria-expanded={!foldedKids}
                aria-controls={kidsId}
                data-testid="subs-toggle"
                onClick={(e) => {
                  animateChildren.current = shouldAnimateChildren(foldedKids, e.detail);
                  foldMotion.prepare(e);
                  env.toggleKids(s.id);
                }}
              >
                <Icon name="hub" size="s" />
                <span data-testid="subs-count">
                  <RollingNumber value={counts.total} />
                </span>
                <span>{counts.total === 1 ? 'sub' : 'subs'}</span>
                <Icon name="cr" size="s" />
              </button>
            ) : (
              <span className="sx-count">
                <Icon name="hub" size="s" />
                <span data-testid="subs-count">0 subs</span>
              </span>
            ))}
        </div>
        <div className="sx-l2" id={statusId}>
          <span className="sx-state">
            <Icon name={status.icon} size="s" />
            {status.label}
          </span>
          {second && <span className="sx-detail">{second}</span>}
        </div>
        {approvalId && (
          <button
            type="button"
            className="sx-notice"
            onClick={() => {
              pickRef.current?.focus();
              env.reviewApproval(approvalId);
            }}
          >
            <Icon name="shield" size="s" />
            {hiddenApprovals.size} {hiddenApprovals.size === 1 ? 'sub needs' : 'subs need'} approval
            <Icon name="cr" size="s" />
          </button>
        )}
        {ask && <InlineAsk key={ask.id} ask={ask} onOpen={select} />}
        {on && status.canRetry && <RetrySession id={s.id} />}
        {hist.length > 0 && <ChildHistory hist={hist} more={more} now={now} onOpen={select} />}
        {!picking && !leaving && (
          <span className="sx-acts">
            {s.archived && (
              <button
                type="button"
                className="sx-ib sx-delete"
                title="Delete permanently"
                aria-label={`Delete ${s.title} permanently`}
                data-testid="session-delete"
                onClick={() => env.onDelete([s.id])}
              >
                <Icon name="trash" size="s" />
              </button>
            )}
            {(s.archived || canArchive(s)) && (
              <button
                type="button"
                className="sx-ib"
                title={s.archived ? 'Unarchive' : 'Archive (Delete)'}
                aria-label={`${s.archived ? 'Unarchive' : 'Archive'} ${s.title}`}
                data-testid={s.archived ? 'session-unarchive' : 'session-archive'}
                onClick={archiveToggle}
              >
                <Icon name={s.archived ? 'undo' : 'archive'} size="s" />
              </button>
            )}
            <button
              type="button"
              className="sx-ib"
              title="More"
              aria-label={`More for ${s.title}`}
              aria-haspopup="menu"
              data-testid="session-more"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                open(r.left, r.bottom + 4);
              }}
            >
              <Icon name="more" size="s" />
            </button>
          </span>
        )}
      </div>
      {(folds || shownKids.length > 0 || showFold) && (
        // biome-ignore lint/a11y/useSemanticElements: tree group, not a form fieldset
        <div className="sx-kids" role="group" id={kidsId} hidden={foldedKids}>
          {shownKids.map((c) => (
            <SessionRow
              key={c.id}
              env={env}
              tree={t}
              s={c}
              depth={depth + 1}
              inArchive={inArchive}
              matchedAbove={selfMatch || matchedAbove}
            />
          ))}
          {showFold && (
            <FinishedFold
              fin={fin}
              open={finOpen}
              onToggle={() => env.toggleFinished(s.id)}
              onArchive={() => env.onArchiveFinished(s, fin)}
            />
          )}
        </div>
      )}
    </div>
  );
}
