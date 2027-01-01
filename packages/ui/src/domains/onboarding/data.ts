import type { BackendId, RecentRepo, RepoInfo } from '@aieditor/shared';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useAction } from '../../api/action.ts';
import { useRpc } from '../../api/hooks.ts';
import { useApp } from '../../state/app.tsx';
import { projectOpenParams } from '../git/open.ts';
import {
  addBrowsedProject,
  inspectedProject,
  mergeProjects,
  openProjects,
  type ProjectRow,
  selectProject,
} from './projects.ts';

export function useProjectChoices(active: boolean, initialPath?: string) {
  const { api, repos } = useApp();
  const discovered = useRpc('repo.discover', active ? {} : null);
  const [rows, setRows] = useState<ProjectRow[]>([]);
  const [picked, setPicked] = useState<readonly string[]>(() => (initialPath ? [initialPath] : []));
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(new Map());
  const opened = useRef<ReadonlyMap<string, RepoInfo>>(new Map());
  const known = useRef<RecentRepo[]>(undefined);
  const running = useRef(false);

  useEffect(() => {
    setRows((current) =>
      mergeProjects(current, [
        ...repos.filter((item) => !item.hidden).map(({ path, name }) => ({ path, name })),
        ...(discovered.data ?? []),
      ]),
    );
  }, [repos, discovered.data]);

  const [submit, opening] = useAction(async (paths: readonly string[]) => {
    if (running.current || !paths.length) return;
    running.current = true;
    try {
      known.current ??= await api.call('repo.recent', {});
      setFailures(new Map());
      const result = await openProjects(paths, opened.current, known.current, {
        open: (path) => api.call('repo.open', projectOpenParams(path)),
        forget: (repoId) => api.call('repo.forget', { repoId }),
      });
      opened.current = result.opened;
      setFailures(result.failures);
      return result.active;
    } finally {
      running.current = false;
    }
  });

  async function addPath(path: string, single: boolean) {
    let row: ProjectRow;
    try {
      row = inspectedProject(await api.call('repo.inspect', { path }));
    } catch (error) {
      row = { path, name: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path };
      setFailures((current) => new Map(current).set(path, (error as Error).message));
    }
    const added = addBrowsedProject(rows, row);
    setRows((current) => addBrowsedProject(current, row).rows);
    setPicked((current) => (single ? [added.path] : selectProject(current, added.path, false)));
    return added.path;
  }

  return {
    discovered,
    rows,
    picked,
    failures,
    addPath,
    submit,
    opening,
    toggle: (path: string) => setPicked((current) => selectProject(current, path, true)),
  };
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
