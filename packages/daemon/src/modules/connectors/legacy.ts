import { isDeepStrictEqual } from 'node:util';
import { MAX_CONNECTORS } from './store.ts';

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Files from before D130 had a second switch for automations and could hold plugins. A server that was on for
 * either is on, and a server that came with a plugin becomes an ordinary one with its key.
 */
export function upgradeStored(raw: unknown): unknown {
  if (!isRow(raw) || !Array.isArray(raw.connectors)) return raw;
  const { plugins, ...file } = raw;
  const connectors = raw.connectors.map((c) => {
    if (!isRow(c) || !('automation' in c)) return c;
    const { automation, ...rest } = c;
    return automation === true ? { ...rest, enabled: true } : rest;
  });
  const names = new Set(connectors.map((c) => (isRow(c) ? String(c.name).toLowerCase() : '')));
  for (const plugin of Array.isArray(plugins) ? plugins : []) {
    const manifest = isRow(plugin) && isRow(plugin.manifest) ? plugin.manifest : undefined;
    const server = Array.isArray(manifest?.mcpServers) ? manifest.mcpServers[0] : undefined;
    if (!isRow(server) || typeof server.name !== 'string' || names.has(server.name.toLowerCase())) continue;
    if (connectors.length >= MAX_CONNECTORS) break;
    names.add(server.name.toLowerCase());
    const { credential: header, ...target } = server;
    // A hand edit to a manifest cannot send an existing key to another address.
    const key =
      typeof header === 'string' &&
      typeof plugin.credential === 'string' &&
      isDeepStrictEqual(plugin.credentialTarget, server)
        ? { [header]: plugin.credential }
        : {};
    connectors.push({
      name: target.name,
      enabled: true,
      transport: 'http',
      url: target.url,
      env: {},
      headers: key,
    });
  }
  return { ...file, connectors };
}
