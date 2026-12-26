import { useRef } from 'react';
import { IconButton } from '../../../design/controls.tsx';
import { Icon } from '../../../design/Icon.tsx';
import type { SidebarState } from './useSidebarState.ts';

export function SidebarHead({
  filter,
  onNew,
  onPlusMenu,
  menuOpen,
  collapse,
  onFold,
}: {
  filter: SidebarState['filter'];
  onNew: () => void;
  onPlusMenu: (x: number, y: number) => void;
  menuOpen: boolean;
  collapse: boolean;
  onFold: (() => void) | undefined;
}) {
  const input = useRef<HTMLInputElement>(null);
  const clear = () => {
    filter.close();
    input.current?.focus();
  };
  return (
    <>
      <div className="sx-head">
        <span className="sx-h" data-testid="sidebar-title">
          Sessions
        </span>
        <span className="sp" />
        <div className="sx-new">
          <button
            type="button"
            className="sx-hb"
            title="New session (⌘N)"
            aria-label="New session"
            data-testid="new-session-btn"
            onClick={onNew}
            onContextMenu={(e) => {
              e.preventDefault();
              onPlusMenu(e.clientX, e.clientY);
            }}
          >
            <Icon name="plus" /> New <span className="sx-new-label">session</span>
          </button>
          <button
            type="button"
            className="sx-hb"
            aria-label="More session options"
            title="More session options"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              onPlusMenu(r.left, r.bottom + 4);
            }}
          >
            <Icon name="cd" size="s" />
          </button>
        </div>
      </div>
      <div className="sx-search row gap-1h">
        <div className="sx-q" data-testid="session-search">
          <Icon name="search" size="s" />
          <input
            ref={input}
            value={filter.query}
            placeholder="Search sessions"
            aria-label="Search sessions and repositories"
            data-testid="session-filter"
            onChange={(e) => filter.setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                clear();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                e.currentTarget.closest('.sx-wrap')?.querySelector<HTMLElement>('[role="treeitem"]')?.focus();
              }
            }}
          />
          {filter.query && <IconButton icon="x" label="Clear search" ghost size="s" onClick={clear} />}
        </div>
        <IconButton
          icon={collapse ? 'collapseall' : 'expandall'}
          ghost
          label={collapse ? 'Collapse all repositories' : 'Expand all repositories'}
          disabled={!onFold}
          onClick={onFold}
        />
      </div>
    </>
  );
}
