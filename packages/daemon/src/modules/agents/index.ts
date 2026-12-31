import path from 'node:path';
import type { DaemonContext } from '../../core/context.ts';
import { RpcFailure } from '../../core/errors.ts';
import type { Router } from '../../core/router.ts';
import type { TerminalHost } from '../terminal/index.ts';
import { AcpBackend } from './acp/backend.ts';
import { codexHasSession } from './acp/codexHistory.ts';
import { ACP_PROFILES } from './acp/profiles.ts';
import { ApiKeys } from './apiKeys.ts';
import type { LaunchSpec } from './backend.ts';
import { ClaudeNativeBackend } from './claude-native/backend.ts';
import { HookRouter } from './claude-native/hooks.ts';
import { launcherFor, resolveDeleteLaunch } from './launch.ts';

export { type SubagentHistory, subagentHistory } from './claude-native/subagent.ts';

export interface AgentsModuleOptions {
  /** The terminal drawer that shows claude-native's PTYs (registerTerminal's service). */
  terminals: TerminalHost;
  /** Tests inject their own ACP launcher (a fixture agent). */
  resolveLaunch?: (backend: keyof typeof ACP_PROFILES) => LaunchSpec | Promise<LaunchSpec>;
}

/**
 * Agent backends (D22): every ACP profile and Claude native mode, installed into the session
 * registry once. Native mode also mounts its hook route and answers `native.attention`.
 */
export function registerAgents(router: Router, ctx: DaemonContext, opts: AgentsModuleOptions): void {
  const keys = new ApiKeys(path.join(ctx.config.dataDir, 'agent-keys.json'), ctx.log.child('api-keys'));
  const launcher = launcherFor(ctx.settings, (backend) => keys.env(backend));
  const resolveAcp = opts.resolveLaunch ?? launcher;
  for (const profile of Object.values(ACP_PROFILES)) {
    ctx.sessions.registerBackend(
      new AcpBackend(profile, {
        resolveLaunch: resolveAcp,
        ...(opts.resolveLaunch
          ? {}
          : { resolveDelete: () => resolveDeleteLaunch(profile.backend), hasSession: codexHasSession }),
        log: ctx.log.child(profile.backend),
        appVersion: ctx.config.version,
      }),
    );
  }

  const hooks = new HookRouter(ctx.log.child('hooks'));
  let baseUrl: string | null = null;
  ctx.onStart.push(({ url }) => {
    baseUrl = url;
  });
  ctx.httpRoutes.push(hooks.route);
  const native = new ClaudeNativeBackend({
    terminals: opts.terminals,
    hooks,
    log: ctx.log.child('claude-native'),
    dataDir: ctx.config.dataDir,
    baseUrl: () => baseUrl,
    resolveLaunch: () => launcher('claude-native'),
    repoOf: (id) => ctx.sessions.get(id)?.repoId,
    onAttention: (a) => ctx.bus.emit('native.attention', a),
  });
  ctx.sessions.registerBackend(native);
  ctx.bus.onAny((topic, data) => {
    if (topic === 'session.removed') void native.forget((data as { sessionId: string }).sessionId);
  });
  ctx.onStop.push(() => native.stopAll());
  ctx.onStop.push(() => keys.stop());

  router.register('agents.setApiKey', async ({ backend, key }) => {
    await keys.set(backend, key, launcher(backend));
    return null;
  });
  router.register('native.answer', async ({ sessionId, dialogId, action }) => {
    const session = native.session(sessionId);
    if (!session) throw new RpcFailure('not_found', 'Claude is no longer running');
    await session.answerDialog(dialogId, action);
    return null;
  });
  router.register('native.attention', ({ sessionId }) => native.attention(sessionId));
}
