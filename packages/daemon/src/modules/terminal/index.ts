import type { DaemonContext } from '../../core/context.ts';
import type { Router } from '../../core/router.ts';
import { TerminalService } from './service.ts';

/* Public API for other domains: Claude native mode (agents/claude-native) runs its CLI in a PTY. */
export { type Pty, type PtySpawnOptions, ptyEnv, spawnPty } from './pty.ts';
export type { AdoptOptions, TerminalService } from './service.ts';
/** What another domain may do with the drawer: hand it a PTY to show, and take it back. */
export type TerminalHost = Pick<TerminalService, 'adopt' | 'release'>;

/**
 * PTY terminal drawer (D15, desktop only). Owner: W3. Returns the service so the composition root
 * can hand it to the agents module (claude-native shows its PTYs here).
 */
export function registerTerminal(router: Router, ctx: DaemonContext): TerminalService {
  const terminals = new TerminalService(ctx.bus, ctx.log.child('terminal'));
  ctx.onStop.push(() => terminals.stopAll());

  const starting = new Set<{ repoId: string; key: string; result: Promise<unknown> }>();
  router.register('terminal.list', async ({ repoId, key }) => {
    // When a caller lost the launch reply, wait for that command to register before answering.
    if (key) {
      await Promise.allSettled(
        [...starting]
          .filter((run) => run.key === key && (!repoId || run.repoId === repoId))
          .map((run) => run.result),
      );
    }
    return terminals.list(repoId, key);
  });
  router.register('terminal.open', async ({ repoId, cwd, cols, rows }) => {
    const repo = await ctx.repos.require(repoId);
    return terminals.openShell({ repoId, repoPath: repo.path, cwd, cols, rows });
  });
  router.register('terminal.run', async ({ repoId, ...options }) => {
    const result = ctx.repos
      .require(repoId)
      .then((repo) => terminals.runCommand({ repoId, repoPath: repo.path, ...options }));
    if (!options.key) return result;
    const run = { repoId, key: options.key, result };
    starting.add(run);
    try {
      return await result;
    } finally {
      starting.delete(run);
    }
  });
  router.register('terminal.write', ({ terminalId, data }) => {
    terminals.write(terminalId, data);
    return null;
  });
  router.register('terminal.resize', ({ terminalId, cols, rows }) => {
    terminals.resize(terminalId, cols, rows);
    return null;
  });
  router.register('terminal.close', ({ terminalId }) => {
    terminals.close(terminalId);
    return null;
  });
  router.register('terminal.snapshot', ({ terminalId }) => terminals.snapshot(terminalId));
  return terminals;
}
