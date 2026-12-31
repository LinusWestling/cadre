import { type ReactNode, useEffect, useId, useRef } from 'react';
import { IconButton } from '../../../design/controls.tsx';
import { useEscape } from '../../../design/hooks/useEscape.ts';
import { Icon } from '../../../design/Icon.tsx';
import { RollingNumber } from '../../../design/RollingNumber.tsx';
import { ArchivedTaskPin } from '../../../domains/sessions/components/TaskPin.tsx';
import { ArchiveActions } from './ArchiveActions.tsx';
import { type ArchivedTasks, archiveSelection, chatKey, taskKey } from './archiveList.ts';
import type { SidebarState } from './useSidebarState.ts';

export function ArchivedTask({ entry, ui }: { entry: ArchivedTasks[number]; ui: SidebarState }) {
  const key = taskKey(entry);
  const toggle = () => ui.togglePick(key);
  return (
    <ArchivedTaskPin {...entry} picked={ui.picked?.has(key)} onToggle={ui.picked ? toggle : undefined} />
  );
}

/** Keep the archive reachable even with a long list of repositories. */
export function ArchiveDock({
  ui,
  tasks,
  chatIds,
  children,
  onDelete,
}: {
  ui: SidebarState;
  tasks: ArchivedTasks;
  chatIds: string[];
  children?: ReactNode;
  onDelete: (ids: string[], tasks: ArchivedTasks) => void;
}) {
  const { archive, setArchive } = ui;
  const id = useId();
  const opener = useRef<HTMLButtonElement | null>(null);
  const close = () => {
    setArchive(false);
    opener.current?.focus();
  };
  useEscape(close, archive);
  const count = chatIds.length + tasks.length;
  const { picked, setPicked } = ui;
  // Leave selection after the last checked row disappears, including changes on another device.
  const cleared =
    !!picked?.size &&
    !chatIds.some((id) => picked.has(chatKey(id))) &&
    !tasks.some((entry) => picked.has(taskKey(entry)));
  useEffect(() => {
    if (cleared) setPicked(null);
  }, [cleared, setPicked]);
  return (
    <>
      <div className="sx-dock">
        <button
          ref={opener}
          type="button"
          className="btn block"
          aria-expanded={archive}
          aria-controls={archive ? id : undefined}
          aria-label={`Archive, ${count}`}
          data-testid="archived-toggle"
          onClick={() => setArchive(!archive)}
        >
          <Icon name="archive" />
          Archive <RollingNumber value={count} />
        </button>
      </div>
      {archive && (
        <section id={id} className="sx-archive" aria-label="Archive">
          <div className="row gap-1 sx-archive-head">
            {count > 0 && (
              <ArchiveActions
                picked={picked}
                shownIds={[...chatIds.map(chatKey), ...tasks.map(taskKey)]}
                onPick={setPicked}
                onDelete={(keys) => {
                  const selected = archiveSelection(chatIds, tasks, keys);
                  onDelete(selected.ids, selected.tasks);
                }}
              />
            )}
            <span className="sp" />
            <IconButton icon="x" label="Close archive" ghost onClick={close} />
          </div>
          {count ? (
            <div data-testid="archived-group">{children}</div>
          ) : (
            <p>{ui.q ? 'No archive matches' : 'Archive is empty'}</p>
          )}
        </section>
      )}
    </>
  );
}
