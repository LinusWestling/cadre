import type { Connector } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import type { Router } from '../../core/router.ts';
import { discoverMcpImports } from './import.ts';
import { deleteMemory, listMemories, saveMemory, shareMemory } from './memory.ts';
import { agentTools } from './tools.ts';

/**
 * The profile menu's knowledge views: tools per harness (read from each CLI's own config, never
 * written) and the memories agents saved for a repository (Claude Code's per-project store).
 */
export function registerKnowledge(
  router: Router,
  ctx: DaemonContext,
  opts: { connectors: () => Promise<Connector[]> },
): void {
  const repoPath = async (repoId: string) => (await ctx.repos.require(repoId)).path;
  const notFound = (e: unknown): never => {
    if ((e as { code?: string }).code === 'not_found') fail('not_found', (e as Error).message);
    throw e;
  };

  router.register('agents.tools', async ({ backend, repoId }) =>
    agentTools(
      backend,
      repoId ? await repoPath(repoId) : undefined,
      await opts.connectors(),
      ctx.sessions.backend(backend)?.remoteMcpSupport?.(),
    ),
  );
  router.register('agents.mcpImport', async ({ repoId }) =>
    discoverMcpImports(repoId ? await repoPath(repoId) : undefined, await opts.connectors()),
  );
  router.register('memory.list', async ({ repoId }) => listMemories(await repoPath(repoId)));
  router.register('memory.save', async ({ repoId, ...m }) =>
    saveMemory(await repoPath(repoId), m).catch(notFound),
  );
  router.register('memory.delete', async ({ repoId, id }) => deleteMemory(await repoPath(repoId), id));
  router.register('memory.share', async ({ repoId, id }) =>
    shareMemory(await repoPath(repoId), id).catch(notFound),
  );
}
