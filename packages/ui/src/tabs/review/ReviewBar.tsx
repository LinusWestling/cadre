import type { GitStatus } from '@aieditor/shared';
import { type ReactNode, useCallback, useState } from 'react';
import { IconButton, Segmented } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Menu, type MenuItem } from '../../design/Popover.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import type { RemoteOp } from './useGit.ts';
import type { ReviewCmd } from './util.ts';

export type View = 'split' | 'uni' | 'edit';

const VIEWS = [
  { value: 'split', label: 'Split', testid: 'view-split' },
  { value: 'uni', label: 'Unified', testid: 'view-uni' },
  { value: 'edit', label: 'Edit', testid: 'view-edit' },
] as const;

const MORE: ReadonlyArray<[icon: string, label: string, cmd: ReviewCmd]> = [
  ['history', 'History', 'log'],
  ['stash', 'Stash changes…', 'stash'],
  ['merge', 'Merge a branch…', 'merge'],
  ['branch', 'New branch…', 'new-branch'],
  ['cmd', 'Keyboard shortcuts', 'keys'],
];

/** Toolbar over the diff: view switch + Fetch / Pull / Push + the ⋯ menu (cr-more). */
export function ReviewBar({
  title,
  view,
  onView,
  wrap,
  onWrap,
  narrow,
  status,
  busy,
  remote,
  onFetch,
  onPull,
  onPush,
  onCmd,
  extra,
  wrapBar,
}: {
  title: ReactNode;
  view?: View | undefined;
  onView?: ((v: View) => void) | undefined;
  wrap?: boolean | undefined;
  onWrap?: (() => void) | undefined;
  narrow: boolean;
  status: GitStatus | undefined;
  busy: boolean;
  /** The one of the three under way: its button says so. */
  remote?: RemoteOp | undefined;
  onFetch: () => void;
  onPull: () => void;
  onPush: () => void;
  onCmd: (c: ReviewCmd) => void;
  extra?: ReactNode;
  /** Let the toolbar flow onto a second line instead of running out of its panel. */
  wrapBar?: boolean;
}) {
  const [moreAnchor, setMoreAnchor] = useState<HTMLButtonElement | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const closeMore = useCallback(() => setMoreOpen(false), []);
  const moreItems: MenuItem[] = [
    ...MORE.map(([icon, label, cmd]) => ({ icon, label, run: () => onCmd(cmd) })),
    {
      icon: 'trash',
      label: 'Discard all changes…',
      danger: true,
      divider: true,
      run: () => onCmd('discard-all'),
    },
  ];
  const head = status?.branch;
  const ahead = head?.ahead ?? 0;
  const behind = head?.behind ?? 0;
  const noUpstream = !!head?.branch && !head.upstream;
  const unborn = !!head && head.oid === null && !!head.branch;
  return (
    <div className={wrapBar ? 'ph review-bar wrapbar' : 'ph review-bar'}>
      {title}
      <span className="sp" />
      {extra}
      {view && onView && (
        <Segmented
          value={view}
          options={narrow ? VIEWS.filter((v) => v.value !== 'split') : VIEWS}
          onChange={onView}
          ariaLabel="Diff view"
        />
      )}
      {view && view !== 'edit' && onWrap && (
        <button
          type="button"
          className={`btn sm ghost${wrap ? ' on' : ''}`}
          aria-pressed={wrap}
          title="Wrap long lines (W)"
          onClick={onWrap}
          data-testid="wrap-btn"
        >
          Wrap
        </button>
      )}
      <span className="row review-remote">
        <button
          type="button"
          className="btn sm ghost"
          onClick={onFetch}
          disabled={busy}
          aria-busy={remote === 'git.fetch'}
          data-testid="fetch-btn"
          title="Fetch"
        >
          <Icon name="refresh" size="s" />
          {remote === 'git.fetch' ? 'Fetching…' : narrow ? '' : 'Fetch'}
        </button>
        <button
          type="button"
          className="btn sm ghost"
          onClick={onPull}
          disabled={busy || !head?.upstream}
          aria-busy={remote === 'git.pull'}
          data-testid="pull-btn"
          title={
            head?.upstream
              ? `Pull from ${head.upstream}`
              : unborn
                ? 'Nothing to pull yet: this repository has no commits'
                : 'No upstream to pull from'
          }
        >
          <Icon name="down" size="s" />
          {remote === 'git.pull'
            ? 'Pulling…'
            : (!narrow || behind > 0) && (
                <span>
                  {narrow ? '' : 'Pull '}
                  {behind > 0 && <RollingNumber key={head?.branch} value={behind} />}
                </span>
              )}
        </button>
        <button
          type="button"
          className="btn sm"
          onClick={onPush}
          disabled={busy || !head?.branch || unborn}
          aria-busy={remote === 'git.push'}
          data-testid="push-btn"
          title={
            unborn
              ? 'Make a first commit before publishing'
              : noUpstream
                ? 'Publish this branch to origin'
                : 'Push'
          }
        >
          <Icon name="up" size="s" />
          {remote === 'git.push' ? (
            'Pushing…'
          ) : (
            <span>
              {noUpstream ? 'Publish ' : 'Push '}
              {ahead > 0 && <RollingNumber key={head?.branch} value={ahead} />}
            </span>
          )}
        </button>
        <IconButton
          icon="more"
          label="More Git actions"
          size="s"
          ghost
          ref={setMoreAnchor}
          onClick={() => setMoreOpen((o) => !o)}
          data-testid="more-btn"
        />
        {moreOpen && (
          <Menu anchor={moreAnchor} align="right" items={moreItems} onClose={closeMore} testId="more-menu" />
        )}
      </span>
    </div>
  );
}
