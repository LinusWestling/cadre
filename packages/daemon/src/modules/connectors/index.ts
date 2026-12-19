import type { ChildProcess } from 'node:child_process';
import { unwatchFile, watchFile } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Connector } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import type { Router } from '../../core/router.ts';
import { connectorFile, existing } from './file.ts';
import { probeConnector } from './probe.ts';
import { saveInto, toLaunch, toPublic } from './store.ts';

export interface Connectors {
  /** The connectors as clients see them (names of env vars and headers, never their values). */
  list(): Promise<Connector[]>;
}

/**
 * Connectors: MCP servers the user connects once in the app. Every session gets the enabled ones at its
 * CLI's start, whatever the harness (ACP `mcpServers`, Claude's `--mcp-config`), next to the hub. Owns
 * `<dataDir>/connectors.json` (mode 0600: it holds API keys). Never writes any CLI's own config files.
 */
export function registerConnectors(router: Router, ctx: DaemonContext): Connectors {
  const file = connectorFile(ctx.config.dataDir);
  const load = () =>
    file.load(false).catch(() => {
      ctx.log.warn('connectors.json could not be read');
      return [];
    });
  let revision = 0;
  let published: Connector[] | undefined;
  const changed = (list: Connector[]) => {
    revision++;
    published = list;
    ctx.bus.emit('connectors.changed', list);
    return list;
  };
  const list = async () => (await load()).map(toPublic);
  // Watch the path across atomic replacements, including creation of the first connector.
  // Launches read directly so they never have to wait for the next poll.
  ctx.onStart.push(() => {
    const target = path.join(ctx.config.dataDir, 'connectors.json');
    const refresh = async () => {
      const current = ++revision;
      try {
        const next = (await file.load()).map(toPublic);
        if (current === revision && !isDeepStrictEqual(next, published)) changed(next);
      } catch {
        ctx.log.warn('Cannot refresh connectors.json');
      }
    };
    watchFile(target, { interval: 500, persistent: false }, refresh);
    ctx.onStop.push(() => {
      unwatchFile(target, refresh);
      revision++;
    });
  });
  ctx.sessions.setMcpServers(async () => toLaunch(await load()));

  router.register('connectors.list', list);
  router.register('connectors.save', (params) => file.save(params).then(changed));
  router.register('connectors.setEnabled', (params) => file.setEnabled(params).then(changed));
  router.register('connectors.remove', (params) => file.remove(params).then(changed));
  // A test starts the connector's own command: whatever is still running goes down with the daemon.
  const probing = new Set<ChildProcess>();
  ctx.onStop.push(() => {
    for (const child of probing) child.kill('SIGKILL');
  });
  router.register('connectors.test', async ({ name, connector, replaces }) => {
    const stored = await load();
    // A form's connector goes through the same checks as a save, and gets its kept values the same way.
    const target = connector
      ? saveInto(stored, connector, replaces).find((c) => c.name === connector.name)
      : existing(stored, name as string);
    if (!target) return fail('not_found', 'No such connector');
    return probeConnector(target, {
      onChild: (child) => {
        probing.add(child);
        child.once('close', () => probing.delete(child));
      },
    });
  });
  return { list };
}
