import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  APP_NAME,
  type InstalledPlugin,
  newerPluginVersion,
  type ParsedParams,
  pluginSetup,
} from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import { MAX_CONNECTORS, type StoredConnector } from './store.ts';

type StoredPlugin = InstalledPlugin & { credential?: string };
export interface Integrations {
  /** Includes projections of bundled servers. Only the manual entries are serialized here. */
  connectors: StoredConnector[];
  plugins: StoredPlugin[];
}

export function publicPlugins({ plugins }: Integrations): InstalledPlugin[] {
  return plugins.map(({ manifest, revision }) => ({ manifest, revision }));
}

export function pluginGuidance({ plugins }: Integrations) {
  const sections = plugins.flatMap(({ manifest: m }) => {
    if (!m.instructions && !m.skills.length) return [];
    return [
      [
        `[${APP_NAME} plugin ${m.id} ${m.version}]`,
        m.instructions,
        ...m.skills.map((s) => `Skill ${m.id}/${s.name} — ${s.description}\n${s.instructions}`),
      ]
        .filter(Boolean)
        .join('\n'),
    ];
  });
  return sections.length ? `${sections.join('\n\n')}\n[End of ${APP_NAME} plugin guidance]\n\n` : '';
}

function add(state: Integrations, plugin: StoredPlugin): Integrations {
  const { manifest, revision, credential } = plugin;
  const server = manifest.mcpServers[0];
  const next = { ...state, plugins: [...state.plugins, plugin] };
  if (state.plugins.some((p) => p.manifest.id === manifest.id))
    fail('conflict', 'This plugin is already installed.');
  if (next.plugins.length > 32 || pluginGuidance(next).length > 12000)
    fail(
      'bad_request',
      'Installed plugins are limited to 32 packages and 12,000 characters of combined guidance.',
    );
  if (server) {
    if (state.connectors.some((c) => c.name.toLowerCase() === server.name.toLowerCase()))
      fail('conflict', `An MCP server already uses the name ${server.name}.`);
    if (state.connectors.length >= MAX_CONNECTORS) fail('bad_request', 'Too many MCP servers.');
    next.connectors = [
      ...state.connectors,
      {
        name: server.name,
        transport: server.transport,
        url: server.url,
        enabled: true,
        plugin: { id: manifest.id, revision },
        env: {},
        headers: server.credential && credential ? { [server.credential]: credential } : {},
      },
    ];
  }
  return next;
}

/** Never execute a malformed bundle. Strict writers also compare the roundtrip with the entire file. */
export function readIntegrations(connectors: StoredConnector[], raw: unknown): Integrations {
  let state: Integrations = { connectors, plugins: [] };
  const file = raw as { version?: unknown; plugins?: unknown } | null;
  const items = file?.version === 1 ? file.plugins : undefined;
  if (Array.isArray(items) && items.length <= 32) {
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const { credentialTarget, ...setup } = item;
      const row = pluginSetup.safeParse(setup);
      if (!row.success || !row.data.revision) continue;
      const plugin = { ...row.data, revision: row.data.revision };
      // A hand edit to a manifest in connectors.json cannot redirect an existing key.
      if (!isDeepStrictEqual(credentialTarget, targetOf(plugin))) continue;
      try {
        state = add(state, plugin);
      } catch {
        // A collision or oversized bundle never displaces a manual server.
      }
    }
  }
  return state;
}

const targetOf = (plugin: StoredPlugin) => (plugin.credential ? plugin.manifest.mcpServers[0] : undefined);

export function serialize({ connectors, plugins }: Integrations) {
  return {
    version: 1,
    connectors: connectors.filter((c) => !c.plugin),
    ...(plugins.length
      ? { plugins: plugins.map((p) => (p.credential ? { ...p, credentialTarget: targetOf(p) } : p)) }
      : {}),
  };
}

export function removePlugin(
  state: Integrations,
  { id, revision }: ParsedParams<'plugins.remove'>,
): Integrations {
  if (!state.plugins.some((p) => p.manifest.id === id && p.revision === revision))
    fail('conflict', 'The installed plugin changed. Reopen its details to review it again.');
  return {
    plugins: state.plugins.filter((p) => p.manifest.id !== id),
    connectors: state.connectors.filter((c) => c.plugin?.id !== id),
  };
}

/** An update or test is a complete replacement. Credentials never carry over, even on the same host. */
export function savePlugin(state: Integrations, setup: ParsedParams<'plugins.save'>): Integrations {
  const { manifest, revision } = setup;
  if (revision) {
    const rest = removePlugin(state, { id: manifest.id, revision });
    const old = state.plugins.find((p) => p.manifest.id === manifest.id)?.manifest;
    const rotating = !!setup.credential && isDeepStrictEqual(manifest, old);
    if (!old || (!rotating && !newerPluginVersion(manifest.version, old.version)))
      fail('conflict', 'Use a newer version to change this plugin.');
    return add(rest, { ...setup, revision: randomUUID() });
  }
  return add(state, { ...setup, revision: randomUUID() });
}
