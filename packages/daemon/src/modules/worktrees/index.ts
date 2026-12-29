import { sessionNeedsCheckout } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import type { Router } from '../../core/router.ts';
import { checkoutKey, releaseChatLocks, replacementCheckout } from './chatCheckouts.ts';
import { WorktreeService } from './service.ts';

export { type Checkout, listCheckouts } from './checkouts.ts';
export type { WorktreeService } from './service.ts';

/**
 * The daemon's one WorktreeService. Built by the composition root (modules/index.ts), which hands
 * the same instance to worktree RPCs, the hub (spawned sessions' worktrees) and session.create.
 */
export function createWorktreeService(ctx: DaemonContext): WorktreeService {
  return new WorktreeService({
    repos: ctx.repos,
    dataDir: ctx.config.dataDir,
    worktreeRoot: () => ctx.settings.get().worktreeRoot,
    inUse: (dir) =>
      ctx.sessions
        .list()
        .some((s) => sessionNeedsCheckout(s) && checkoutKey(s.worktreePath) === checkoutKey(dir)),
    saved: (dir) => ctx.sessions.list().some((s) => checkoutKey(s.worktreePath) === checkoutKey(dir)),
    sessionTitle: (id) => ctx.sessions.get(id)?.title,
  });
}

/**
 * Git worktrees for parallel and hub-spawned sessions (D5). Default location: sibling folder
 * `../<repo>.wt/<branch>` (NOTES q12). Owner: W4. Merge-back uses W1's git methods from the UI
 * (guarded git.commit in the worktree, git.merge in the parent checkout).
 */
export function registerWorktrees(router: Router, ctx: DaemonContext, wt: WorktreeService): void {
  const migration = releaseChatLocks(ctx);
  ctx.onStop.push(() => migration);
  ctx.sessions.setCheckoutRecovery((chat, stopped) => replacementCheckout(ctx, wt, chat, stopped));
  ctx.bus.onAny((topic, data) => {
    if (topic !== 'session.removed') return;
    void wt
      .untag((data as { sessionId: string }).sessionId)
      .catch((e) => ctx.log.warn('worktrees: could not forget a deleted session', { error: String(e) }));
  });
  router.register('worktree.list', ({ repoId }) => wt.list(repoId));
  router.register('worktree.create', ({ repoId, branch, from }) => wt.create(repoId, branch, from));
  router.register('worktree.remove', async ({ repoId, path, force, deleteBranch }) => {
    await migration;
    const r = await wt.remove(repoId, path, force, deleteBranch);
    ctx.bus.emit('repo.updated', await ctx.repos.require(repoId));
    return r;
  });
}
