import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HUB_TOKEN_ENV, type ProviderUsage, type SessionSummary } from '@aieditor/shared';
import type { DaemonContext, HttpRoute } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import type { Router } from '../../core/router.ts';
import type { HubLaunch } from '../agents/backend.ts';
import { createHubRoute, HUB_HTTP_PATH } from './http.ts';
import type { InactivityTiming } from './inactivity.ts';
import type { LoginResumeTiming } from './loginResumes.ts';
import { effectiveLimits } from './policy.ts';
import { type HubDeps, HubService, type HubWorktrees } from './service.ts';
import { HubTokens } from './tokens.ts';

/** Absolute path of the shim entry (`shim.ts` in dev, `shim.js` when built). */
export const SHIM_PATH = (() => {
  const here = fileURLToPath(import.meta.url);
  return path.join(path.dirname(here), `shim${path.extname(here)}`);
})();

export interface HubRuntime {
  service: HubService;
  tokens: HubTokens;
  route: HttpRoute;
  /** Set once the daemon listens; until then sessions get no hub. */
  setPort(port: number): void;
  launchFor(session: SessionSummary): HubLaunch | null;
}

/** Env var that carries a session's hub token to the shim (never argv: `ps` shows argv). */
export { HUB_TOKEN_ENV };

/**
 * Hub MCP server given to every session (D23–D25): list/read sessions in the same repo, spawn
 * (approval enforced HERE, D24/D33), send_message, wait, report_to_parent. Agent-to-agent text is
 * untrusted. Owner: W4.
 */
export function registerHub(
  router: Router,
  ctx: DaemonContext,
  {
    proposeConnector,
    automations,
    devPreview,
    worktrees,
    usage,
    nativeHubWaitMs,
    firstTurnMs,
    launchMs,
    stallMs,
    restartRetryMs,
    loginTiming,
    inactivityTiming,
  }: {
    devPreview?: HubDeps['devPreview'];
    proposeConnector?: HubDeps['proposeConnector'];
    automations?: HubDeps['automations'];
    worktrees: HubWorktrees;
    usage?: () => ProviderUsage[];
    restartRetryMs?: number[];
    loginTiming?: LoginResumeTiming;
    inactivityTiming?: InactivityTiming;
    nativeHubWaitMs?: number;
    firstTurnMs?: number;
    launchMs?: number;
    stallMs?: number;
  },
): HubRuntime {
  const log = ctx.log.child('hub');
  const tokens = new HubTokens();
  const service = new HubService({
    ...(proposeConnector ? { proposeConnector } : {}),
    ...(automations ? { automations } : {}),
    devPreview,
    sessions: ctx.sessions,
    settings: ctx.settings,
    bus: ctx.bus,
    log,
    providerCap: (provider) => ctx.settings.get().providerConcurrency[provider],
    limits: () => effectiveLimits(ctx.settings.get().hub),
    usageWarnPct: () => ctx.settings.get().usageWarnPct,
    usageWarn: () => ctx.settings.get().usageWarn,
    autoArchive: () => ctx.settings.get().hub.autoArchive !== false,
    kimiAgentApproval: () => ctx.settings.get().hub.kimiAgentApproval === true,
    worktrees,
    ...(usage ? { usage } : {}),
    ...(nativeHubWaitMs ? { nativeHubWaitMs } : {}),
    ...(firstTurnMs ? { firstTurnMs } : {}),
    ...(launchMs ? { launchMs } : {}),
    ...(stallMs ? { stallMs } : {}),
    ...(restartRetryMs ? { restartRetryMs } : {}),
    ...(loginTiming ? { loginTiming } : {}),
    ...(inactivityTiming ? { inactivityTiming } : {}),
  });
  const route = createHubRoute({ hub: service, tokens, log });
  let port: number | null = ctx.config.port || null;

  const launchFor = (session: SessionSummary): HubLaunch | null => {
    if (!port) return null;
    // Codex sub-agents never reach the hub (codex-acp #761): accepted (ARCHITECTURE §4.4).
    if (session.origin === 'subagent') return null;
    const token = tokens.issue(session.id);
    return {
      command: process.execPath,
      args: [
        SHIM_PATH,
        'hub-shim',
        '--session',
        session.id,
        '--url',
        `http://127.0.0.1:${port}${HUB_HTTP_PATH}`,
        '--token-env',
        HUB_TOKEN_ENV,
      ],
      env: {
        [HUB_TOKEN_ENV]: token,
        // Inside the packaged app execPath is Electron; this makes it behave as plain Node.
        ELECTRON_RUN_AS_NODE: '1',
      },
    };
  };
  ctx.sessions.setHubLauncher(launchFor);
  ctx.sessions.setHubLimitReader((parentId, limit) => service.limitOverrides.value(parentId, limit));
  ctx.bus.onAny((topic, data) => {
    if (topic === 'session.removed') tokens.revoke((data as { sessionId: string }).sessionId);
  });

  ctx.httpRoutes.push(route);
  ctx.onStart.push(({ port: p }) => {
    port = p;
    service.start();
  });
  ctx.onStop.push(() => service.dispose());

  router.register('hub.limitRaise.respond', ({ requestId, value }, { role }) => {
    if (role !== 'desktop' && role !== 'device') return fail('forbidden', 'only the user can raise a limit');
    return service.respondToLimit(requestId, value, role);
  });
  router.register('hub.limitOverride.list', ({ sessionId }) => service.limitOverrides.list(sessionId));
  router.register('hub.limitOverride.reset', ({ sessionId, limit }, { role }) => {
    if (role !== 'desktop' && role !== 'device') return fail('forbidden', 'only the user can reset a limit');
    service.resetLimit(sessionId, limit);
    return null;
  });
  router.register('hub.spawn.list', () => service.listRequests());
  router.register('hub.spawn.respond', async ({ requestId, ...answer }, caller) => {
    await service.respond(requestId, answer, caller.role);
    return null;
  });
  router.register('hub.loginDone', ({ provider }) => {
    service.loginDone(provider);
    return null;
  });
  router.register('hub.autoDelegate.set', ({ sessionId, enabled }) =>
    service.setAutoDelegate(sessionId, enabled),
  );
  router.register('hub.handoff', ({ sessionId, ...opts }) => service.handoff(sessionId, opts));

  return {
    service,
    tokens,
    route,
    setPort: (p) => {
      port = p;
    },
    launchFor,
  };
}
