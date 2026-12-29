import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { APP_NAME, type SessionSummary } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { git } from '../git/runner.ts';
import { repoIdFor } from '../repos/index.ts';
import { listCheckouts } from './checkouts.ts';

// Session creation and worktree listing both resolve real paths. Git uses forward slashes on Windows.
export function checkoutKey(dir: string) {
  const key = path.resolve(dir);
  return process.platform === 'win32' ? key.toLowerCase() : key;
}

/** Git locks survive sleep, archiving, quitting the app and ordinary out-of-app worktree cleanup.
 * Never take over another owner's lock or remove a checkout when a chat is deleted. */
export function guardChatCheckouts(ctx: DaemonContext) {
  const reason = `${APP_NAME} saved chat (${repoIdFor(ctx.config.dataDir)}). Do not unlock or remove. Delete archived chats in ${APP_NAME} to release.`;
  const paths = new Map<string, string>();
  const pending = new Map<string, Promise<void>>();
  const resolving = new Map<string, Promise<void>>();
  const needed = (key: string) => Array.from(paths.values()).includes(key);

  async function reconcile(dir: string) {
    // A linked checkout has a .git file. Skip primary checkouts, plain folders and missing paths.
    if (
      !(await stat(path.join(dir, '.git')).then(
        (s) => s.isFile(),
        () => false,
      ))
    )
      return;
    const entries = await listCheckouts(dir);
    const tree = entries.slice(1).find((e) => checkoutKey(e.path) === dir);
    if (!tree) return;
    if (needed(dir)) {
      if (!tree.locked) await git(dir, ['worktree', 'lock', '--reason', reason, '--', tree.path]);
    } else if (tree.lockReason === reason) {
      await git(dir, ['worktree', 'unlock', '--', tree.path]);
    }
  }

  // A deletion may race the first lock, and another chat can open while unlocking.
  async function sync(dir: string) {
    // Older sessions can use an alias (for example /var on macOS). Serialize by physical checkout.
    const key = checkoutKey(await realpath(dir).catch(() => dir));
    if (key !== dir) for (const [id, stored] of paths) if (stored === dir) paths.set(id, key);
    const next = (pending.get(key) ?? Promise.resolve()).catch(() => {}).then(() => reconcile(key));
    pending.set(key, next);
    const done = () => {
      if (pending.get(key) === next) pending.delete(key);
    };
    next.then(done, done);
    return next;
  }
  function schedule(dir: string) {
    const key = checkoutKey(dir);
    const job = sync(key).finally(() => {
      if (resolving.get(key) === job) resolving.delete(key);
    });
    resolving.set(key, job);
    return job;
  }
  function background(dir: string) {
    return schedule(dir).catch((error) =>
      ctx.log.warn('Could not update the worktree lock for a chat', { error: String(error) }),
    );
  }
  const remember = (s: SessionSummary) => paths.set(s.id, checkoutKey(s.worktreePath));
  for (const s of ctx.sessions.list()) if (s.worktreePath) remember(s);
  // Restore older chats without launching a git process for every checkout at once.
  const restored = [...new Set(paths.values())];
  const restoring = (async () => {
    for (const dir of restored) await background(dir);
  })();
  ctx.bus.onAny((topic, data) => {
    if (topic === 'session.created') {
      const chat = data as SessionSummary;
      if (!chat.worktreePath) return;
      remember(chat);
      void background(chat.worktreePath);
    }
    if (topic === 'session.removed') {
      const { sessionId } = data as { sessionId: string };
      const dir = paths.get(sessionId);
      paths.delete(sessionId);
      if (dir && !needed(dir)) void background(dir);
    }
  });
  ctx.sessions.setCheckoutGuard((dir) => resolving.get(checkoutKey(dir)) ?? schedule(dir));
  ctx.onStop.push(async () => {
    await restoring;
    await Promise.allSettled([...resolving.values(), ...pending.values()]);
  });
}
