import type { RepoInfo } from '@aieditor/shared';
import { useAction } from '../../api/action.ts';
import { useApp } from '../../state/app.tsx';
import { desktop } from '../../state/desktop.ts';
import { canOpenFolder } from './logic.ts';

export function projectOpenParams(path: string) {
  return { path, folder: true } as const;
}

/** Open a project folder through the desktop picker and make it the active workspace. */
export function useOpenRepository(onOpen?: (repo: RepoInfo) => void) {
  const { api, setRepo } = useApp();
  const [open, busy] = useAction(async (path: string) => {
    const repo = await api.call('repo.open', projectOpenParams(path));
    setRepo(repo);
    onOpen?.(repo);
    return repo;
  });
  const openFolder = async () => {
    const path = await desktop?.pickFolder();
    if (path) await open(path);
  };
  return { open, openFolder, busy, available: canOpenFolder(api.role) };
}
