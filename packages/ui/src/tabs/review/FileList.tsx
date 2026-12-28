// biome-ignore-all lint/a11y/useSemanticElements: wireframe rows and checkboxes hold nested controls, so they are not native buttons/inputs
import type { GitDiffFile, GitStatus } from '@aieditor/shared';
import { Icon } from '../../design/Icon.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { FileTree, indent } from '../../domains/git/FileTree.tsx';
import { baseName, dirName } from '../../domains/git/logic.ts';
import type { DiffResult } from '../../domains/git/reviewDiffs.ts';
import { type ChangedFile, stagedPaths } from './changes.ts';
import type { Selection, Side } from './selection.ts';
import { stateClass, stateLetter } from './util.ts';

function patch(result: DiffResult) {
  return result instanceof Error ? undefined : result;
}

function Counts({ f }: { f: GitDiffFile | undefined }) {
  if (!f) return <span className="n" />;
  if (f.binary) return <span className="n">bin</span>;
  return (
    <span className="n">
      <span className="a">{f.additions ? `+${f.additions}` : ''}</span>{' '}
      <span className="d">{f.deletions ? `−${f.deletions}` : ''}</span>
    </span>
  );
}

function Row({
  path,
  side,
  name,
  letter,
  cls,
  diff,
  on,
  check,
  onSelect,
  onToggle,
  title,
  tree,
}: {
  tree?: { depth: number; parent: string | null; tab: boolean } | undefined;
  path: string;
  side: Side;
  name: string;
  letter: string;
  cls: string;
  diff: GitDiffFile | undefined;
  on: boolean;
  check?: boolean | 'mixed' | undefined;
  onSelect: () => void;
  onToggle?: (() => void) | undefined;
  title: string;
}) {
  const checkLabel =
    check === true ? 'Unstage file' : check === 'mixed' ? 'Stage remaining changes' : 'Stage file';
  return (
    <div
      className={`frow${on ? ' on' : ''}`}
      onClick={onSelect}
      onKeyDown={tree ? undefined : (e) => e.key === 'Enter' && onSelect()}
      role={tree ? 'treeitem' : 'button'}
      tabIndex={tree ? (tree.tab ? 0 : -1) : 0}
      style={tree ? { paddingLeft: indent(tree.depth) } : undefined}
      title={title}
      data-tree-row={tree ? '' : undefined}
      data-tree-kind={tree ? 'file' : undefined}
      data-tree-id={tree ? path : undefined}
      data-tree-parent={tree?.parent ?? undefined}
      data-testid="file-row"
      data-path={path}
      data-side={side}
      aria-current={on ? 'true' : undefined}
    >
      {check !== undefined && (
        <span
          role="checkbox"
          aria-checked={check}
          aria-label={checkLabel}
          aria-disabled={!onToggle}
          tabIndex={-1}
          className={`chk ${check === 'mixed' ? 'part' : check ? 'on' : 'hov'}`}
          title={checkLabel}
          onClick={(e) => {
            e.stopPropagation();
            onToggle?.();
          }}
          onKeyDown={() => {}}
        />
      )}
      <span className={`gst ${cls}`}>{letter}</span>
      {name.endsWith('/') ? (
        <span className="nm mono dirnm">
          <Icon name="folder" size="s" />
          <span className="ell">{name}</span>
        </span>
      ) : (
        <span className="nm mono">{name}</span>
      )}
      <Counts f={diff} />
    </div>
  );
}

/** The flat view: files under a small heading per folder. */
function FlatRows<T extends { path: string }>({
  items,
  row,
}: {
  items: T[];
  row: (item: T) => React.ReactNode;
}) {
  let last: string | null = null;
  return (
    <>
      {items.map((it) => {
        const d = dirName(it.path);
        // Top-level entries need no "root" heading: only real folders get one.
        const heading = d !== last && d !== '.';
        last = d;
        return (
          <div key={it.path} className="stack flat-group">
            {heading && (
              <div className="dirh">
                <Icon name="folder" size="s" />
                <span className="ell" title={d === '.' ? undefined : d}>
                  {d === '.' ? 'root' : d}
                </span>
              </div>
            )}
            {row(it)}
          </div>
        );
      })}
    </>
  );
}

type BulkStage = 'stage' | 'unstage';

export function ChangesList({
  tree = true,
  filter = '',
  items,
  counts,
  staged,
  unstaged,
  sel,
  bulk,
  locked,
  onSelect,
  onStage,
  onUnstage,
  onBulk,
}: {
  tree?: boolean;
  filter?: string;
  items: ChangedFile[];
  counts: GitStatus['counts'];
  staged: ReadonlyMap<string, DiffResult> | undefined;
  unstaged: ReadonlyMap<string, DiffResult> | undefined;
  sel: Selection | null;
  bulk: BulkStage | undefined;
  locked?: boolean;
  onSelect: (s: Selection) => void;
  onStage: (paths: string[]) => void;
  onUnstage: (paths: string[]) => void;
  onBulk: (action: BulkStage) => void;
}) {
  const row = (it: ChangedFile, t?: { depth: number; parent: string | null; tab: boolean }) => {
    const on = sel?.path === it.path && sel.side !== 'base';
    const side = on && sel.side === 'staged' && it.staged ? 'staged' : it.side;
    return (
      <Row
        path={it.path}
        side={side}
        name={baseName(it.path)}
        letter={it.letter}
        cls={it.cls}
        diff={patch((side === 'staged' ? staged : unstaged)?.get(it.path))}
        on={on}
        check={it.staged && it.unstaged ? 'mixed' : it.staged}
        title={it.entry.origPath ? `${it.entry.origPath} → ${it.path}` : it.path}
        tree={t}
        onSelect={() => onSelect({ path: it.path, side })}
        onToggle={
          locked
            ? undefined
            : () => {
                if (it.unstaged) onStage([it.path]);
                else onUnstage(stagedPaths(it.entry));
              }
        }
      />
    );
  };

  return (
    <>
      {(items.length > 0 || (bulk && !locked)) && (
        <div className="grp stage-actions">
          <span className="cap">
            Staged · <RollingNumber value={counts.staged} />
          </span>
          <span className="sp" />
          <button
            type="button"
            className="btn sm ghost"
            data-testid="stage-all"
            disabled={locked || !!bulk || counts.unstaged + counts.untracked === 0}
            aria-busy={bulk === 'stage'}
            onClick={() => onBulk('stage')}
          >
            {bulk === 'stage' ? 'Staging…' : 'Stage all'}
          </button>
          <button
            type="button"
            className="btn sm ghost"
            data-testid="unstage-all"
            disabled={locked || !!bulk || counts.staged === 0}
            aria-busy={bulk === 'unstage'}
            onClick={() => onBulk('unstage')}
          >
            {bulk === 'unstage' ? 'Unstaging…' : 'Unstage all'}
          </button>
        </div>
      )}
      {tree ? (
        <FileTree
          scope="changes"
          items={items}
          cls={(it) => it.cls}
          selectedPath={sel?.path ?? null}
          forceOpen={!!filter}
          renderFile={row}
          folderActions={(files) => {
            if (locked) return [];
            const stage = files.filter((f) => f.unstaged).map((f) => f.path);
            const unstage = files.filter((f) => f.staged).flatMap((f) => stagedPaths(f.entry));
            return [
              ...(stage.length ? [{ label: 'Stage', title: 'Stage folder', run: () => onStage(stage) }] : []),
              ...(unstage.length
                ? [{ label: 'Unstage', title: 'Unstage folder', run: () => onUnstage(unstage) }]
                : []),
            ];
          }}
        />
      ) : (
        <FlatRows items={items} row={row} />
      )}
    </>
  );
}

/** "Changed since <base>" (cr-vsbase): read-only list, no staging. */
export function BaseList({
  tree = true,
  filter = '',
  base,
  files,
  diffs,
  sel,
  onSelect,
}: {
  tree?: boolean;
  filter?: string;
  base: string | null;
  files: Pick<GitDiffFile, 'path' | 'status'>[] | undefined;
  diffs: ReadonlyMap<string, DiffResult>;
  sel: Selection | null;
  onSelect: (s: Selection) => void;
}) {
  const sorted = [...(files ?? [])]
    .filter((f) => !filter || f.path.toLowerCase().includes(filter))
    .sort((a, b) => a.path.localeCompare(b.path));
  const row = (
    f: Pick<GitDiffFile, 'path' | 'status'>,
    t?: { depth: number; parent: string | null; tab: boolean },
  ) => (
    <Row
      path={f.path}
      side="base"
      name={baseName(f.path)}
      letter={stateLetter(f.status)}
      cls={stateClass(f.status)}
      diff={patch(diffs.get(f.path))}
      on={sel?.path === f.path && sel.side === 'base'}
      title={f.path}
      tree={t}
      onSelect={() => onSelect({ path: f.path, side: 'base' })}
    />
  );
  return (
    <>
      {base && (
        <div className="grp">
          <span className="cap">
            Changed since {base} · <RollingNumber value={sorted.length} />
          </span>
        </div>
      )}
      {tree ? (
        <FileTree
          scope="base"
          items={sorted}
          cls={(f) => stateClass(f.status)}
          selectedPath={sel?.side === 'base' ? sel.path : null}
          forceOpen={!!filter}
          renderFile={(f, t) => row(f, t)}
        />
      ) : (
        <FlatRows items={sorted} row={row} />
      )}
    </>
  );
}
