import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { unwatchFile, watchFile } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  type Connector,
  type ConnectorCheck,
  type ConnectorProposal,
  connectorSummary,
  type HubToolInput,
} from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import type { Router } from '../../core/router.ts';
import { connectorFile, existing } from './file.ts';
import { probeConnector } from './probe.ts';
import { type StoredConnector, saveInto, toLaunch } from './store.ts';

export interface Connectors {
  /** The connectors as clients see them (names of env vars and headers, never their values). */
  list(): Promise<Connector[]>;
  propose(sessionId: string, input: HubToolInput<'add_connector'>): Promise<string>;
  /** Ask a remote server whether it still takes the saved key. False only when it turns the key away. */
  keyWorks(name: string): Promise<boolean>;
}

/** An unattended run waits this long for the answer, then starts anyway. */
const KEY_CHECK_MS = 15_000;

/**
 * Connectors: MCP servers the user connects once in the app. Each session gets its granted servers at its
 * CLI's start, whatever the harness (ACP `mcpServers`, Claude's `--mcp-config`), next to the hub. Owns
 * `<dataDir>/connectors.json` (mode 0600: it holds API keys). Never writes any CLI's own config files.
 */
export function registerConnectors(router: Router, ctx: DaemonContext): Connectors {
  const load = () =>
    file.read(false).catch(() => {
      ctx.log.warn('connectors.json could not be read');
      return [];
    });
  let revision = 0;
  let published: Connector[] | undefined;
  /** Revisions whose key was turned away. A new key or address is another revision. */
  const rejected = new Set<string>();
  const changed = (list: Connector[]) => {
    revision++;
    const next = marked(list);
    if (!isDeepStrictEqual(next, published)) ctx.bus.emit('connectors.changed', next);
    published = next;
  };
  const file = connectorFile(ctx.config.dataDir, changed, (message) => ctx.log.warn(message));
  const marked = (list: Connector[]) =>
    list.map((c) => (c.revision && rejected.has(c.revision) ? { ...c, keyRejected: true } : c));
  const list = async () => marked(file.publicList(await load()));
  /** Keep what a check of a saved server said about its key, and tell every list that shows it. */
  async function checked(server: StoredConnector, check: ConnectorCheck) {
    const of = file.publicList([server])[0]?.revision;
    const refused = check.kind === 'refused';
    if (!of || refused === rejected.has(of)) return;
    if (refused) rejected.add(of);
    else rejected.delete(of);
    changed(file.publicList(await load()));
  }
  // Watch the path across atomic replacements, including creation of the first connector.
  // Launches read directly so they never have to wait for the next poll.
  ctx.onStart.push(() => {
    const target = path.join(ctx.config.dataDir, 'connectors.json');
    const refresh = async () => {
      const current = ++revision;
      try {
        const next = file.publicList(await file.read(false));
        if (current === revision) changed(next);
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
  ctx.sessions.setIntegrations(async () => toLaunch(await load()));

  router.register('connectors.list', async (_, caller) => {
    return caller.role === 'device'
      ? (await list()).map(connectorSummary)
      : marked(file.publicList(await file.read(false)));
  });
  router.register('connectors.save', (params) => file.save(params));
  router.register('connectors.setEnabled', (params) => file.setEnabled(params));
  router.register('connectors.remove', (params) => file.remove(params));
  // A test starts the connector's own command: whatever is still running goes down with the daemon.
  const probing = new Set<ChildProcess>();
  let stopping = false;
  ctx.onStop.push(() => {
    stopping = true;
    for (const child of probing) child.kill('SIGKILL');
  });
  router.register('connectors.test', async (params) => {
    const target = params.name ? existing(await load(), params.name) : await file.testDraft(params);
    if (!target) return fail('not_found', 'No such connector');
    if (stopping) return fail('conflict', 'The daemon is shutting down.');
    const check = await probeConnector(target, {
      onChild: (child) => {
        probing.add(child);
        child.once('close', () => probing.delete(child));
      },
    });
    if (params.name) await checked(target, check);
    return check;
  });
  const keyWorks: Connectors['keyWorks'] = async (name) => {
    const target = (await load()).find((c) => c.name === name);
    // Without a key there is nothing to turn away, and a local command is left to the agent to start.
    if (!target || target.transport === 'stdio' || !Object.keys(target.headers).length) return true;
    const check = await probeConnector(target, { timeoutMs: KEY_CHECK_MS });
    await checked(target, check);
    return check.kind !== 'refused';
  };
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
      const saved = connector && (await file.save({ connector })).find((c) => c.name === connector.name);
      if (pending.get(proposal.sessionId)?.id === id) pending.delete(proposal.sessionId);
      publish();
      return saved ? { name: saved.name, revision: saved.revision } : null;
    } finally {
      responding.delete(id);
    }
  });
  return { list, propose, keyWorks };
}
