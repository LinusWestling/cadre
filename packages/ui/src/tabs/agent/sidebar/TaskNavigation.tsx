import { useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../../../design/Icon.tsx';
import type { taskPins } from '../../../domains/sessions/task.ts';
import { TaskInspector } from './TaskInspector.tsx';

type Group = { repoId: string; name: string };
type Pins = ReturnType<typeof taskPins>;

export function TaskGroupButton({
  group,
  count,
  open,
  rail = false,
}: {
  group: Group;
  count: number;
  open: (group: Group, button: HTMLButtonElement) => void;
  rail?: boolean;
}) {
  if (!count) return null;
  const label = `${group.name} · ${count} ${count === 1 ? 'task' : 'tasks'}`;
  return (
    <button
      type="button"
      className={rail ? 'ib' : 'sx-tasks'}
      role={rail ? undefined : 'treeitem'}
      aria-label={label}
      title={label}
      onClick={(e) => open(group, e.currentTarget)}
    >
      <Icon name="layers" />
      {!rail && (
        <>
          Tasks
          <span className="sp" />
          <span className="t2">{count}</span>
          <Icon name="cr" size="s" />
        </>
      )}
    </button>
  );
}

// Keep the chat list mounted for scroll position and keyboard return, including in rail mode.
export function useTaskNavigation(pins: Pins, onSelect: (id: string) => void) {
  const [group, show] = useState<Group>();
  const fallback = useRef<HTMLElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const entries = group && pins.get(group.repoId);
  const active = !!entries?.length;
  useLayoutEffect(() => {
    if (!active && trigger.current) {
      const button = trigger.current;
      trigger.current = null;
      show(undefined);
      if (button.isConnected) button.focus({ preventScroll: true });
      else fallback.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
      fallback.current = null;
    }
  }, [active]);
  const close = () => show(undefined);
  return {
    open: (g: Group, button: HTMLButtonElement) => {
      fallback.current = button.closest('aside');
      trigger.current = button;
      show(g);
    },
    inspector:
      group && entries?.length ? (
        <TaskInspector
          repoName={group.name}
          pins={entries}
          onClose={close}
          onChat={(id) => {
            close();
            onSelect(id);
          }}
        />
      ) : null,
  };
}
