import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { SessionSummary } from '@aieditor/shared';
import { repoIdFor } from '../repos/index.ts';
import { listCheckouts } from '../worktrees/index.ts';

export const taskRepo = (s: SessionSummary) => s.taskRepoId ?? s.repoId;
export const taskParent = (s: SessionSummary) => !s.parentId && s.origin === 'user';

/** Git lists the main checkout (or the bare repository itself) first, even from a linked checkout. */
export async function mainTaskRepo(
  repoId: string,
  cwd: string,
  source: 'project' | 'legacy-chat' = 'project',
): Promise<string> {
  const project = repoIdFor(cwd) === repoId;
  if (!project && source === 'project') return repoId;
  const gitFile = await stat(path.join(cwd, '.git')).catch(() => undefined);
  if (!gitFile || (project && !gitFile.isFile())) return repoId;
  const checkouts = await listCheckouts(cwd).catch(() => []);
  const main = checkouts[0];
  // An old project may have fallen off the recent list. Only trust a sibling if Git still lists it.
  if (!main || (!project && !checkouts.some((c) => repoIdFor(c.path) === repoId))) return repoId;
  return repoIdFor(await realpath(main.path).catch(() => main.path));
}
