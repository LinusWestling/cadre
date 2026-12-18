import type { BackendId } from '@aieditor/shared';
import { useState, useSyncExternalStore } from 'react';
import { useAction } from '../../api/action.ts';
import { useRpc } from '../../api/hooks.ts';
import { useApp } from '../../state/app.tsx';
import { projectOpenParams } from '../git/open.ts';

export function useProjectChoices(active: boolean, path: string | null) {
  const { api, repo, setRepo } = useApp();
  const discovered = useRpc('repo.discover', active ? {} : null);
  const selected = useRpc('repo.inspect', active && path && path !== repo?.path ? { path } : null);
  const [error, setError] = useState('');
  const [open, opening] = useAction(async (chosen: string) => {
    setError('');
    if (chosen === repo?.path) return repo;
    try {
      const info = await api.call('repo.open', projectOpenParams(chosen));
      setRepo(info);
      return info;
    } catch (e) {
      setError((e as Error).message);
      throw e;
    }
  });
  return { discovered, selected, error, open, opening, clear: () => setError('') };
}

type FirstTask = {
  backend?: BackendId | undefined;
  repoId?: string | undefined;
  result?: { id: string; readOnly: boolean } | undefined;
};

let firstTask: FirstTask = {};
const listeners = new Set<() => void>();

function setFirstTask(value: FirstTask) {
  firstTask = value;
  for (const listener of listeners) listener();
}

export function chooseSetupAgent(backend: BackendId | undefined, repoId: string | undefined) {
  setFirstTask({ ...firstTask, repoId, backend });
}

export function recordFirstTask(id: string, readOnly: boolean) {
  setFirstTask({ result: firstTask.result ?? { id, readOnly } });
}

export function useFirstTask() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => firstTask,
  );
}
