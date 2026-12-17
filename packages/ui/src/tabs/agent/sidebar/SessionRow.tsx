import {
  type AgentBackendInfo,
  type BackendId,
  formatTool,
  type PermissionRequest,
  type SessionSummary,
} from '@aieditor/shared';
import { Icon } from '../../../design/Icon.tsx';
import { RollingNumber } from '../../../design/RollingNumber.tsx';
import { finishedRows } from '../../../domains/sessions/lanes.ts';
import {
  agentLabel,
  agentParts,
  below,
  countTitle,
  formatAgo,
  keeps,
  lampOf,
  matchesFilter,
  parentActivity,
  showsCounter,
  statusText,
  subCounts,
  type Tone,
  type Tree,
  toneOf,
} from '../../../domains/sessions/list.ts';
import { ChildHistory, FinishedFold, InlineAsk, RowCommand } from './RowParts.tsx';

/** What every row reads from the sidebar: the data, the user's folds and filter, and what a row can do. */
export interface RowEnv {
  /** All sessions, sub-agents included: work below a row counts although it has no row. */
  every: SessionSummary[];
  /** Every session with its sub-agents: a row whose own turn is over still says what they do. */
  everyTree: Tree;
  byBackend: ReadonlyMap<BackendId, AgentBackendInfo>;
  selected: string | null;
  perms: PermissionRequest[];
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
  onArchive: (s: SessionSummary) => void;
  onUnarchive: (s: SessionSummary) => void;
  /** Delete archived sessions for good (the caller confirms). */
  onDelete: (ids: string[]) => void;
  /** Archived sessions ticked for deletion; null when not selecting. */
  picked: ReadonlySet<string> | null;
  togglePick: (id: string) => void;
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
  // Everything at work below the row: its sub-sessions and the sub-agents without a row of their own.
  const counts = inArchive ? NO_COUNTS : subCounts(env.everyTree, s.id, permSet);
  const folds = !inArchive && below(t, s.id).length > 0;
  const fin = inArchive || s.archived ? [] : finishedRows(env.every, s.id);
  const finSet = new Set(fin.map((c) => c.id));
  const finOpen = q !== '' || env.finOpen(s.id);
  const foldedKids = q === '' && !env.kidsOpen(s.id);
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
  // Across repositories an archived session says where it came from (live ones sit under their heading).
  if (s.archived) sub.text = `Archived · ${env.repoName.get(s.repoId) ?? 'unknown repository'}`;
  const last = s.recent?.at(-1);
  const cmdFmt = perm
    ? perm.detail.command
      ? { text: perm.detail.command, mono: true }
      : formatTool('other', perm.title)
    : last
      ? { text: last.title, mono: last.mono === true }
      : undefined;
  const cmdText = cmdFmt?.text;
  const on = s.id === selected;
  const modelsFor = (session: SessionSummary) => env.byBackend.get(session.backend)?.models;
  const tag = agentLabel(s, modelsFor(s));
  const parts = agentParts(s, modelsFor(s));
  const showTag = !kid || !parent || agentLabel(parent, modelsFor(parent)) !== tag;
  const kind =
    s.agentType && !['general-purpose', 'Sub-agent'].includes(s.agentType) ? s.agentType : undefined;
  const title = [s.title, env.tags.get(s.id), kind].filter(Boolean).join(' · ');
  const ask = kid && perm && perm.detail.tool !== 'switch_mode' ? perm : undefined;
  const hist = on && kid ? (s.recent ?? []).slice(0, -1).reverse().slice(0, 4) : [];
  const more = on && kid ? Math.max(0, (s.toolCount ?? 0) - 1 - hist.length) : 0;
  const open = (x: number, y: number) => env.openMenu(s, fin, x, y);
  const picking = inArchive && env.picked !== null;
  const isPicked = picking && !!env.picked?.has(s.id);
  const select = () => (picking ? env.togglePick(s.id) : env.onSelect(s.id));
  const archiveToggle = () => (s.archived ? env.onUnarchive(s) : env.onArchive(s));

  // Running or selected rows show their last two commands (current with a timer, then the one before with its outcome).
  const roomy = !s.archived && (tone === 'run' || tone === 'need' || on);
  const shown = perm ? [] : (s.recent ?? []).slice(-(roomy ? 2 : 1)).reverse();
  const second = (() => {
    const resume = env.autoResumes.get(s.id);
    if (resume) return <span className="sx-st need">{resume}</span>;
    if (pa && !perm) return <span className={`sx-st ${pa.tone === 'need' ? 'need' : 'run'}`}>{pa.text}</span>;
    if (s.statusLine === 'stopping') return <span className="sx-st">{sub.text}</span>;
    // The open chat shows the request itself.
    if (perm && on) return <span className="sx-st">Waiting for your approval</span>;
    if (perm && cmdText)
      return (
        <span className={`sx-cmd${cmdFmt?.mono ? ' mono' : ''}`} title={cmdText}>
          <span className="tx">{cmdText}</span>
        </span>
      );
    if ((kid || tone === 'run') && shown.length > 0 && !s.archived)
      return shown.map((c, i) => <RowCommand key={c.id} s={s} c={c} prev={i > 0} now={now} />);
    return <span className={`sx-st ${sub.cls}`}>{sub.text}</span>;
  })();
  const showFold = fin.length > 0 && !foldedKids && q === '';

  return (
    <div className="sx-node" role="none">
      <div
        className={`sx-row${kid ? ' kid' : ''}${on ? ' on' : ''}${s.archived ? ' arch' : ''}${tone ? ` t-${tone}` : s.archived ? '' : ' t-idle'}`}
        role="none"
      >
        <button
          type="button"
          role="treeitem"
          aria-level={depth + 1}
          aria-selected={picking ? isPicked : on}
          aria-expanded={folds ? !foldedKids : undefined}
          className="sx"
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
              if (picking) env.togglePick(s.id);
              else archiveToggle();
            } else if (e.key === 'ArrowRight' && folds && foldedKids) {
              e.preventDefault();
              env.toggleKids(s.id, true);
            } else if (e.key === 'ArrowLeft' && folds && !foldedKids) {
              e.preventDefault();
              env.toggleKids(s.id, false);
            }
          }}
          aria-keyshortcuts="Delete"
          data-testid="session-row"
          data-picked={picking ? String(isPicked) : undefined}
          data-archived={s.archived ? 'true' : undefined}
          data-child={kid ? 'true' : undefined}
        >
          <span className="sx-l1">
            {picking && <span className={`chk${isPicked ? ' on' : ''}`} aria-hidden="true" />}
            {/* The one state lamp: every row has it in the same column, and nothing else on the row is coloured. */}
            <i className={`sx-dot ${lampOf(tone, !!s.archived)}`} />
            <span className="sx-t" title={title}>
              {s.title}
            </span>
            {showTag && (
              <span className="sx-ag sx-ag-in" title={tag}>
                <span>{parts.model}</span>
                {parts.effort && <span className="e"> · {parts.effort}</span>}
              </span>
            )}
            <span className="sx-r">{formatAgo(s.updatedAt, now)}</span>
          </span>
          {/* Too narrow for the tag beside the title: it gets its own line (CSS picks one), never cut. */}
          {showTag && (
            <span className="sx-ag sx-ag-ln" aria-hidden="true">
              <span>{parts.model}</span>
              {parts.effort && <span className="e"> · {parts.effort}</span>}
            </span>
          )}
          <span className="sx-l2">{second}</span>
        </button>
        {!picking && (
          <span className="sx-acts">
            {s.archived && (
              <button
                type="button"
                className="sx-ib"
                title="Delete permanently"
                aria-label={`Delete ${s.title} permanently`}
                data-testid="session-delete"
                onClick={() => env.onDelete([s.id])}
              >
                <Icon name="trash" size="s" />
              </button>
            )}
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
        {showsCounter(s, counts, folds) && (
          <button
            type="button"
            className={`sx-count${counts.needs ? ' need' : counts.active > 0 ? ' act' : ''}`}
            title={countTitle(counts.active, counts.total, counts.kinds)}
            aria-label={`${folds ? (foldedKids ? 'Expand children' : 'Collapse children') : 'Open the chat'}, ${countTitle(counts.active, counts.total, counts.kinds)}`}
            aria-expanded={folds ? !foldedKids : undefined}
            data-testid={folds ? 'subs-toggle' : 'subs-open'}
            onClick={() => (folds ? env.toggleKids(s.id) : env.onSelect(s.id))}
          >
            <Icon name={folds ? 'cd' : 'agent'} size="s" />
            <span data-testid="subs-count">
              <RollingNumber value={`${counts.active}/${counts.total}`} />
            </span>
          </button>
        )}
        {ask && <InlineAsk ask={ask} onOpen={select} />}
        {hist.length > 0 && <ChildHistory hist={hist} more={more} now={now} onOpen={select} />}
      </div>
      {(shownKids.length > 0 || showFold) && (
        // biome-ignore lint/a11y/useSemanticElements: tree group, not a form fieldset
        <div className="sx-kids" role="group">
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
