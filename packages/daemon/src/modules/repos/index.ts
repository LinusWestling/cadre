import type { DaemonContext } from '../../core/context.ts';
import type { Router } from '../../core/router.ts';
import { RepoChildren } from './children.ts';

/** Repo identity: the registry (owned by the daemon, on DaemonContext) and the id a path gets. */
export { RepoRegistry, repoIdFor } from './registry.ts';

export function registerRepos(router: Router, ctx: DaemonContext): void {
  const children = new RepoChildren(ctx.repos);
  router.register('repo.recent', () => ctx.repos.recent());
  router.register('repo.inspect', ({ path }) => ctx.repos.inspectFolder(path));
  router.register('repo.open', async ({ path, folder }) => {
    const info = await ctx.repos.open(path, folder ?? false, { keepListed: !ctx.settings.get().onboarded });
    ctx.bus.emit('repo.updated', info);
    return info;
  });
  router.register('repo.get', ({ repoId }) => ctx.repos.require(repoId));
  router.register('repo.children', ({ repoId, refresh }) => children.list(repoId, refresh ?? false));
  router.register('repo.forget', async ({ repoId }) => {
    await ctx.repos.forget(repoId);
    ctx.bus.emit('repo.forgotten', { repoId });
    return null;
  });
}
