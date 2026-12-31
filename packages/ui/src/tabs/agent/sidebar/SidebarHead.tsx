import { useRef } from 'react';
import { IconButton } from '../../../design/controls.tsx';
import { Icon } from '../../../design/Icon.tsx';
import { hint } from '../../../state/desktop.ts';
import type { SidebarState } from './useSidebarState.ts';

export function SidebarHead({
  filter,
  automation,
  onNew,
  onPlusMenu,
  menuOpen,
}: {
  filter: SidebarState['filter'];
  automation: { active: boolean; open: () => void };
  onNew: () => void;
  onPlusMenu: (x: number, y: number) => void;
  menuOpen: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const clear = () => {
    filter.close();
    input.current?.focus();
  };
  return (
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
        icon="cycle"
        label="Automations"
        aria-pressed={automation.active}
        onClick={automation.open}
      />
      <IconButton
        icon="plus"
        label="New session"
        title={`New session (${hint('N')}) · Right-click for more options`}
        data-testid="new-session-btn"
        aria-expanded={menuOpen}
        onClick={onNew}
        onContextMenu={(e) => {
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          if (e.clientX || e.clientY) onPlusMenu(e.clientX, e.clientY);
          else onPlusMenu(r.left, r.bottom + 4);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown') return;
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          onPlusMenu(r.left, r.bottom + 4);
        }}
      />
    </div>
  );
}
