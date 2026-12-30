import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { unwatchFile, watchFile } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  type Connector,
  type ConnectorProposal,
  connectorSummary,
  type HubToolInput,
  type InstalledPlugin,
} from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import type { Router } from '../../core/router.ts';
import { connectorFile, existing } from './file.ts';
import { pluginGuidance, publicPlugins, savePlugin } from './plugins.ts';
import { probeConnector } from './probe.ts';
import { saveInto, toLaunch, toPublic } from './store.ts';

export interface Connectors {
  /** The connectors as clients see them (names of env vars and headers, never their values). */
  list(): Promise<Connector[]>;
  propose(sessionId: string, input: HubToolInput<'add_connector'>): Promise<string>;
}

/**
 * Connectors: MCP servers the user connects once in the app. Every session gets the enabled ones at its
 * CLI's start, whatever the harness (ACP `mcpServers`, Claude's `--mcp-config`), next to the hub. Owns
 * `<dataDir>/connectors.json` (mode 0600: it holds API keys). Never writes any CLI's own config files.
 */
export function registerConnectors(router: Router, ctx: DaemonContext): Connectors {
  const read = () =>
    file.read(false).catch(() => {
      ctx.log.warn('connectors.json could not be read');
      return { connectors: [], plugins: [] };
    });
  const load = async () => (await read()).connectors;
  let revision = 0;
  let published: Connector[] | undefined;
  let packages: InstalledPlugin[] | undefined;
  const changed = (list: Connector[], plugins: InstalledPlugin[], serversChanged: boolean) => {
    revision++;
    if (!isDeepStrictEqual(plugins, packages)) {
      packages = plugins;
      ctx.bus.emit('plugins.changed', plugins);
    }
    if (serversChanged || (published && !isDeepStrictEqual(list, published)))
      ctx.bus.emit('connectors.changed', list);
    published = list;
  };
  const file = connectorFile(ctx.config.dataDir, changed, (message) => ctx.log.warn(message));
  const list = async () => (await load()).map(toPublic);
  // Watch the path across atomic replacements, including creation of the first connector.
  // Launches read directly so they never have to wait for the next poll.
  ctx.onStart.push(() => {
    const target = path.join(ctx.config.dataDir, 'connectors.json');
    const refresh = async () => {
      const current = ++revision;
      try {
        const state = await file.read(false);
        const next = state.connectors.map(toPublic);
        const plugins = publicPlugins(state);
        if (current === revision) changed(next, plugins, !isDeepStrictEqual(next, published));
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
  ctx.sessions.setIntegrations(async () => {
    const state = await read();
    return { mcpServers: toLaunch(state.connectors), guidance: pluginGuidance(state) };
  });
  router.register('plugins.list', async () => publicPlugins(await file.read()));
  router.register('plugins.save', async (setup) => {
    await file.savePlugin(setup);
    return null;
  });
  router.register('plugins.remove', async (params) => {
    await file.removePlugin(params);
    return null;
  });
  router.register('plugins.test', async (setup) => {
    const state = savePlugin(await file.read(), setup);
    const target = state.connectors.find((c) => c.plugin?.id === setup.manifest.id);
    if (!target) return fail('bad_request', 'This plugin has no server.');
    return probeConnector(target);
  });

  router.register('connectors.list', async (_, caller) => {
    const servers = await list();
    return caller.role === 'device' ? servers.map(connectorSummary) : servers;
  });
  router.register('connectors.save', (params) => file.save(params));
  router.register('connectors.setEnabled', (params) => file.setEnabled(params));
  router.register('connectors.remove', (params) => file.remove(params));
  // A test starts the connector's own command: whatever is still running goes down with the daemon.
  const probing = new Set<ChildProcess>();
  ctx.onStop.push(() => {
    for (const child of probing) child.kill('SIGKILL');
  });
  router.register('connectors.test', async ({ name, connector, replaces, reviewedEndpoints }) => {
    const stored = await load();
    // A form's connector goes through the same checks as a save, and gets its kept values the same way.
    const target = connector
      ? saveInto(stored, connector, replaces, reviewedEndpoints).find((c) => c.name === connector.name)
      : existing(stored, name as string);
    if (!target) return fail('not_found', 'No such connector');
    return probeConnector(target, {
      onChild: (child) => {
        probing.add(child);
        child.once('close', () => probing.delete(child));
      },
    });
  });
  // The hub may stage a draft only. Testing and committing it remain desktop operations.
  const pending = new Map<string, ConnectorProposal>();
  const proposals = () => Array.from(pending.values());
  const publish = () => ctx.bus.emit('connectors.proposals', proposals());
  const propose: Connectors['propose'] = async (sessionId, input) => {
    const { keys = [], ...server } = input;
    const local = server.transport === 'stdio';
    if (local ? server.url !== undefined : server.command !== undefined || server.args !== undefined)
      fail('bad_request', 'Specify a command for stdio or a URL for HTTP/SSE.');
    if (server.url) {
      const url = URL.parse(server.url);
      if (url?.username || url?.password) fail('bad_request', 'Leave credentials out of the server URL.');
    }
    const names = Object.fromEntries(keys.map((k) => [k, 'placeholder']));
    saveInto(await load(), { ...server, enabled: true, ...(local ? { env: names } : { headers: names }) });
    if (pending.has(sessionId))
      fail('conflict', 'Review or dismiss the pending connector in this chat first.');
    const id = randomUUID();
    pending.set(sessionId, { ...input, id, sessionId });
    publish();
    return id;
  };
  ctx.onStop.push(
    ctx.bus.onAny((topic, data) => {
      if (topic === 'session.removed' && pending.delete((data as { sessionId: string }).sessionId)) publish();
    }),
  );
  router.register('connectors.proposals', proposals);
  const responding = new Set<string>();
  router.register('connectors.respond', async ({ id, connector }) => {
    const proposal = proposals().find((p) => p.id === id);
    if (!proposal || responding.has(id))
      return fail('conflict', 'This connector review is no longer available.');
    responding.add(id);
    try {
      if (connector) await file.save({ connector });
      if (pending.get(proposal.sessionId)?.id === id) pending.delete(proposal.sessionId);
      publish();
      return null;
    } finally {
      responding.delete(id);
    }
  });
  return { list, propose };
}
