import type { ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { Connector } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import type { Router } from '../../core/router.ts';
import { probeConnector } from './probe.ts';
import { normalizeStored, type StoredConnector, saveInto, toLaunch, toPublic } from './store.ts';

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
  const file = path.join(ctx.config.dataDir, 'connectors.json');
  let loaded: Promise<StoredConnector[]> | null = null;
  const load = () => {
    loaded ??= readJson<unknown>(file, null).then(normalizeStored, (e) => {
      // A file that cannot be read is left alone (the next save replaces it) and counts as empty.
      ctx.log.warn('connectors.json could not be read', { error: String(e) });
      return [];
    });
    return loaded;
  };
  let queue: Promise<unknown> = Promise.resolve();
  /** Apply one change after the ones before it, persist it, tell the clients. */
  const change = (fn: (list: StoredConnector[]) => StoredConnector[]): Promise<Connector[]> => {
    const run = async () => {
      const next = fn(await load());
      await writeJson(file, { version: 1, connectors: next });
      loaded = Promise.resolve(next);
      const pub = next.map(toPublic);
      ctx.bus.emit('connectors.changed', pub);
      return pub;
    };
    const result = queue.then(run);
    queue = result.catch(() => undefined);
    return result;
  };
  const existing = (list: StoredConnector[], name: string): StoredConnector =>
    list.find((c) => c.name === name) ?? fail('not_found', `No connector named ${name}`);

  const list = async () => (await load()).map(toPublic);
  ctx.sessions.setMcpServers(async () => toLaunch(await load()));

  router.register('connectors.list', list);
  router.register('connectors.save', ({ connector, replaces }) =>
    change((l) => saveInto(l, connector, replaces)),
  );
  router.register('connectors.setEnabled', ({ name, enabled }) =>
    change((l) => {
      const c = existing(l, name);
      return l.map((x) => (x === c ? { ...c, enabled } : x));
    }),
  );
  router.register('connectors.remove', ({ name }) =>
    change((l) => {
      const c = existing(l, name);
      return l.filter((x) => x !== c);
    }),
  );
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
