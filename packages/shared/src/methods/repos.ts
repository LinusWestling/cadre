/** Repositories and folder workspaces, including first run (ob-repo). */
import { z } from 'zod';
import type { RecentRepo, RepoChild, RepoInfo } from '../domain/git.ts';
import type { DiscoveredRepo } from '../domain/system.ts';
import { def } from './def.ts';
import { empty, repoId, repoOnly } from './schemas.ts';

export const repoMethods = {
  /** Every known project, also the ones removed from the lists (`hidden`): their chats still need the name. */
  'repo.recent': def<RecentRepo[]>()(empty, 'device'),
  /** Describe a selected folder before it is opened and added to recent projects. */
  'repo.inspect': def<RepoInfo>()(z.object({ path: z.string().min(1).max(4096) }).strict(), 'desktop'),
  /** `folder: true` also accepts a plain folder (a workspace of several repositories); otherwise it must be a repository. */
  'repo.open': def<RepoInfo>()(
    z.object({ path: z.string().min(1).max(4096), folder: z.boolean().optional() }).strict(),
    'desktop',
  ),
  /** Git repositories inside a folder workspace (depth <= 3), changed ones first. `refresh` rescans the disk. */
  'repo.children': def<RepoChild[]>()(
    z.object({ repoId, refresh: z.boolean().optional() }).strict(),
    'device',
  ),
  'repo.get': def<RepoInfo>()(repoOnly, 'device'),
  /** Take a project off the lists (`hidden`). Nothing on disk changes, its chats stay; `repo.open` lists it again. */
  'repo.forget': def<null>()(repoOnly, 'desktop'),
  'repo.discover': def<DiscoveredRepo[]>()(empty, 'desktop'),
} as const;
