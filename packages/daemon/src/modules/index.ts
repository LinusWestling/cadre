import type { PreviewDriver } from '@aieditor/shared';
import type { DaemonContext } from '../core/context.ts';
import type { Router } from '../core/router.ts';
import { type AccountDeps, registerAccount } from './account/index.ts';
import { registerAgents } from './agents/index.ts';
import { registerAutomations } from './automations/index.ts';
import { registerConnectors } from './connectors/index.ts';
import { registerDevServer } from './devserver/index.ts';
import { registerFs } from './fs/index.ts';
import { registerGit } from './git/index.ts';
import { registerHub } from './hub/index.ts';
import { registerKnowledge } from './knowledge/index.ts';
import { registerPreview } from './preview/index.ts';
import { type RemoteModuleOptions, registerRemote } from './remote/index.ts';
import { registerRepos } from './repos/index.ts';
import { registerSessions } from './sessions/index.ts';
import { registerSettings } from './settings/index.ts';
import { registerSkills } from './skills/index.ts';
import { registerTerminal } from './terminal/index.ts';
import { registerUsage } from './usage/index.ts';
import { createWorktreeService, registerWorktrees } from './worktrees/index.ts';

/**
 * Every module is listed here once, by the scaffold. Workstreams implement their module's
 * register function and never need to edit this file (keeps parallel merges conflict-free).
 */
export function registerModules(
  router: Router,
  ctx: DaemonContext,
  preview?: PreviewDriver,
  connect?: RemoteModuleOptions['connect'],
  account?: AccountDeps,
): Record<'stopRemote' | 'stopAccount', () => Promise<void>> {
  registerRepos(router, ctx);
  registerGit(router, ctx);
  registerFs(router, ctx);
  const worktrees = createWorktreeService(ctx);
  registerWorktrees(router, ctx, worktrees);
  const sessions = registerSessions(router, ctx, {
    newWorktree: async (mainPath, hint) => (await worktrees.createForSession(mainPath, hint)).path,
  });
  // Usage first: the hub shows its plan windows in list_agents.
  const usage = registerUsage(router, ctx);
  const connectors = registerConnectors(router, ctx);
  const automations = registerAutomations(router, ctx, connectors, sessions.create);
  const devServer = registerDevServer(router, ctx, { agentProcesses: sessions.agentProcesses, preview });
  const hub = registerHub(router, ctx, {
    devPreview: devServer.interact,
    proposeConnector: connectors.propose,
    automations,
    worktrees,
    usage: () => usage.snapshot(),
  });
  registerPreview(router, ctx, { chatFile: sessions.chatFile });
  const terminals = registerTerminal(router, ctx);
  registerAgents(router, ctx, { terminals });
  const remote = registerRemote(router, ctx, {
    connect,
    agentMayAnswer: (r) => hub.service.agentMayAnswer(r),
  });
  registerSkills(router, ctx);
  registerKnowledge(router, ctx, { connectors: connectors.list });
  registerSettings(router, ctx);
  const stopAccount = registerAccount(router, ctx, account, remote.room);
  return { stopRemote: remote.stop, stopAccount };
}
