import type { RepoTaskSnapshot } from '@aieditor/shared';
import { useState } from 'react';
import { Checkbox } from '../../../design/controls.tsx';
import { Icon } from '../../../design/Icon.tsx';
import { RollingNumber } from '../../../design/RollingNumber.tsx';
import { DeleteArchivedTasks } from '../../../domains/sessions/components/DeleteArchivedTasks.tsx';
import { RepoTaskPin } from '../../../domains/sessions/components/TaskPin.tsx';
import { ArchiveActions } from './ArchiveActions.tsx';

type Tasks = RepoTaskSnapshot['archived'];
const keyOf = ({ repoId, task }: Tasks[number]) => `${repoId}:${task.revision}`;

export function ArchivedTasks({ tasks, filtering }: { tasks: Tasks; filtering: boolean }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const [deleting, setDeleting] = useState<Tasks>();
  const shown = open || filtering;
  return (
    <div className="sx-archived" data-testid="archived-tasks">
      <button
        type="button"
        className="sx-archived-h"
        aria-expanded={shown}
        onClick={() => {
          setOpen(!open);
          setPicked(null);
        }}
      >
        <span>
          Archived tasks · <RollingNumber value={tasks.length} />
        </span>
        <Icon name={shown ? 'cd' : 'cr'} size="s" />
      </button>
      {shown && (
        <>
          <div className="row task-selection">
            <ArchiveActions
              picked={picked}
              shownIds={tasks.map(keyOf)}
              onPick={setPicked}
              onDelete={(ids) => {
                const selected = new Set(ids);
                setDeleting(tasks.filter((entry) => selected.has(keyOf(entry))));
              }}
            />
          </div>
          {tasks.map((entry) => {
            const id = keyOf(entry);
            return (
              <div key={id} className="row gap-2 task-selection-row">
                {picked && (
                  <Checkbox
                    label={`Select ${entry.task.title}`}
                    on={picked.has(id)}
                    onChange={(on) => {
                      const next = new Set(picked);
                      if (on) next.add(id);
                      else next.delete(id);
                      setPicked(next);
                    }}
                  />
                )}
                <RepoTaskPin {...entry} archived />
              </div>
            );
          })}
        </>
      )}
      {deleting && (
        <DeleteArchivedTasks
          tasks={deleting}
          onClose={(deleted) => {
            setDeleting(undefined);
            if (deleted) setPicked(null);
          }}
        />
      )}
    </div>
  );
}
