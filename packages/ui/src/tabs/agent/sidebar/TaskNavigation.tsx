import { useLayoutEffect, useRef, useState } from 'react';
import { useAction } from '../../../api/action.ts';
import { latest } from '../../../api/latest.ts';
import { Icon } from '../../../design/Icon.tsx';
import type { taskPins } from '../../../domains/sessions/task.ts';
import { useApp } from '../../../state/app.tsx';
import { requestBoard } from '../../../state/plan.ts';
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
  const { api, repo, setRepo, setTab } = useApp();
  const [group, show] = useState<Group>();
  const fallback = useRef<HTMLElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [navigation] = useState(latest);
  const entries = group && pins.get(group.repoId);
  const active = !!entries?.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: changing repositories invalidates a pending Board lookup.
  useLayoutEffect(() => {
    if (!active && trigger.current) {
      const button = trigger.current;
      trigger.current = null;
      show(undefined);
      if (button.isConnected) button.focus({ preventScroll: true });
      else fallback.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
      fallback.current = null;
    }
    return navigation.cancel;
  }, [active, navigation, repo?.id]);
  const close = () => {
    navigation.cancel();
    show(undefined);
  };
  const [board] = useAction(async (repoId: string, id?: string) => {
    const current = navigation.begin();
    if (repoId !== repo?.id) {
      const project = await api.call('repo.get', { repoId }).catch((error) => {
        if (current()) throw error;
        return null;
      });
      if (!project || !current()) return;
      setRepo(project);
    }
    requestBoard(repoId, id, repo);
    setTab('plan');
  });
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
          onBoard={board}
          cancelBoard={navigation.cancel}
        />
      ) : null,
  };
}
