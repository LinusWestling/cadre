import type { RepoTaskSnapshot } from '@aieditor/shared';
import { type ReactNode, useId, useRef } from 'react';
import { IconButton } from '../../../design/controls.tsx';
import { useEscape } from '../../../design/hooks/useEscape.ts';
import { Icon } from '../../../design/Icon.tsx';
import { RollingNumber } from '../../../design/RollingNumber.tsx';
import { ArchiveActions } from './ArchiveActions.tsx';
import { ArchivedTasks } from './ArchivedTasks.tsx';
import type { SidebarState } from './useSidebarState.ts';

/** Keep the archive reachable even with a long list of repositories. */
export function ArchiveDock({
  ui,
  tasks,
  chatIds,
  children,
  onDelete,
}: {
  ui: SidebarState;
  tasks: RepoTaskSnapshot['archived'];
  chatIds: string[];
  children: ReactNode;
  onDelete: (ids: string[]) => void;
}) {
  const { archive, setArchive } = ui;
  const id = useId();
  const opener = useRef<HTMLButtonElement | null>(null);
  const close = () => {
    setArchive(null);
    opener.current?.focus();
  };
  useEscape(close, archive !== null);
  const button = (section: 'chats' | 'tasks', label: string, count: number) => (
    <button
      type="button"
      className="btn ghost"
      aria-expanded={archive === section}
      aria-controls={archive === section ? id : undefined}
      aria-label={`Archived ${section}, ${count}`}
      data-testid={section === 'chats' ? 'archived-toggle' : 'archived-tasks-toggle'}
      onClick={(e) => {
        opener.current = e.currentTarget;
        setArchive(archive === section ? null : section);
      }}
    >
      <Icon name={section === 'chats' ? 'archive' : 'check'} size="s" />
      {label} <RollingNumber value={count} />
    </button>
  );
  return (
    <>
      <div className="sx-dock">
        {button('chats', 'Chats', chatIds.length)}
        {button('tasks', 'Tasks', tasks.length)}
      </div>
      {archive && (
        <section id={id} className="sx-archive" aria-label="Archive">
          <div className="row gap-1">
            <strong className="grow">Archived {archive}</strong>
            <IconButton icon="x" label="Close archive" ghost onClick={close} />
          </div>
          {archive === 'tasks' ? (
            tasks.length ? (
              <ArchivedTasks key={ui.q} tasks={tasks} />
            ) : (
              <p>No archived tasks</p>
            )
          ) : chatIds.length ? (
            <div data-testid="archived-group">
              <ArchiveActions
                picked={ui.picked}
                shownIds={chatIds}
                onPick={ui.setPicked}
                onDelete={onDelete}
              />
              {children}
            </div>
          ) : (
            <p>No archived chats</p>
          )}
        </section>
      )}
    </>
  );
}
