import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { APP_NAME, type SessionSummary } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { git } from '../git/runner.ts';
import { repoIdFor } from '../repos/index.ts';
import { listCheckouts } from './checkouts.ts';
import type { WorktreeService } from './service.ts';

export function checkoutKey(dir: string) {
  const key = path.resolve(dir);
  return process.platform === 'win32' ? key.toLowerCase() : key;
}

/** Older builds pinned even archived chats. Only release the exact lock this profile created. */
export async function releaseChatLocks(ctx: DaemonContext) {
  const reason = `${APP_NAME} saved chat (${repoIdFor(ctx.config.dataDir)}). Do not unlock or remove. Delete archived chats in ${APP_NAME} to release.`;
  for (const dir of new Set(ctx.sessions.list().map((s) => s.worktreePath))) {
    if (!dir) continue;
    try {
      if (!(await stat(path.join(dir, '.git'))).isFile()) continue;
      const key = checkoutKey(await realpath(dir));
      const tree = (await listCheckouts(dir)).slice(1).find((e) => checkoutKey(e.path) === key);
      if (tree?.lockReason === reason) await git(dir, ['worktree', 'unlock', '--', tree.path]);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        ctx.log.warn('Could not check a legacy worktree lock', { error: String(error) });
    }
  }
}

/** Only an explicit follow-up needs a checkout. Reading or unarchiving a chat is independent of Git. */
export async function replacementCheckout(
  ctx: DaemonContext,
  wt: WorktreeService,
  chat: SessionSummary,
  stopped: () => boolean,
) {
  if (repoIdFor(chat.worktreePath) === chat.repoId) return;
  try {
    await stat(chat.worktreePath);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const repo = await ctx.repos.requireLocation(chat.repoId);
  if (
    stopped() ||
    repo.kind !== 'repo' ||
    repo.id !== chat.repoId ||
    checkoutKey(repo.mainPath) === checkoutKey(chat.worktreePath)
  )
    return;
  const fresh = await wt.createForSession(repo.mainPath, `resume-${chat.id.slice(0, 8)}`, {
    sessionId: chat.id,
    sessionTitle: chat.title,
  });
  return fresh.path;
}
