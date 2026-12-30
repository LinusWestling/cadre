import {
  APP_NAME,
  type InstalledPlugin,
  newerPluginVersion,
  type PluginManifest,
  pluginManifest,
} from '@aieditor/shared';
import { matchesIntegration } from './catalog.ts';

export const releaseKit: PluginManifest = pluginManifest.parse({
  schemaVersion: 1,
  id: 'release-kit',
  name: 'Release kit',
  version: '1.0.0',
  author: `${APP_NAME}`,
  description: 'Draft release notes from merged pull requests and flag breaking changes.',
  requires: ['GitHub access to the repository', 'A read-only GitHub token for the MCP server'],
  instructions:
    'For release work, cite the merged pull requests. Never tag, publish or push without explicit confirmation.',
  mcpServers: [
    {
      name: 'release-github',
      transport: 'http',
      url: 'https://api.githubcopilot.com/mcp/',
      credential: 'Authorization',
    },
  ],
  skills: [
    {
      name: 'release-notes',
      description: 'Draft release notes for a tag range.',
      instructions:
        'Confirm the base tag and target commit. Compare them with local Git and look up merged pull requests on GitHub if available. Group user-facing changes by feature, fix and migration. Link each item to evidence and flag any unverified detail.',
    },
  ],
});

export const pluginTemplate: PluginManifest = {
  schemaVersion: 1,
  id: 'review-kit',
  name: 'Review kit',
  version: '1.0.0',
  author: 'Local',
  description: 'Review a change before opening a pull request.',
  requires: [],
  instructions:
    'When reviewing a change, report risks by severity with file references and a regression test suggestion.',
  mcpServers: [],
  skills: [],
};

export type PluginReview = {
  manifest: PluginManifest;
  source: 'Installed' | `${typeof APP_NAME} catalog` | 'Manifest';
  installed?: InstalledPlugin;
};

export function matchesPlugin(query: string, m: PluginManifest) {
  return matchesIntegration(
    query,
    m.name,
    m.id,
    m.description,
    m.author,
    'Plugin',
    m.mcpServers[0]?.name ?? '',
  );
}

// Bundled skill bodies are reviewed only in Skills & guidance. Keep them out of prefilled editors.
export function editorText(m: PluginManifest) {
  return JSON.stringify({ ...m, skills: m.skills.length ? undefined : [] }, null, 2);
}

export function parsePlugin(
  text: string,
  base: PluginManifest,
  installed?: InstalledPlugin,
): PluginReview | string {
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    return `Check the JSON syntax in ${APP_NAME.toLowerCase()}-plugin.json.`;
  }
  if (base.skills.length && obj && typeof obj === 'object' && !Array.isArray(obj) && !('skills' in obj))
    obj = { ...obj, skills: base.skills };
  const result = pluginManifest.safeParse(obj);
  if (!result.success) {
    const first = result.error.issues[0];
    const path = first?.path.join('.') || 'manifest';
    return (
      'Check ' +
      path +
      '. ' +
      (first?.code === 'unrecognized_keys'
        ? 'Remove unsupported fields and keep secrets outside the manifest.'
        : first?.message)
    );
  }
  const manifest = result.data;
  if (installed) {
    if (manifest.id !== installed.manifest.id) return 'Keep the same plugin ID for an update.';
    if (!newerPluginVersion(manifest.version, installed.manifest.version))
      return `Use a version newer than ${installed.manifest.version}.`;
  }
  return { manifest, source: 'Manifest', installed };
}

export function pluginChanges(old: PluginManifest, next: PluginManifest) {
  const changes: string[] = [];
  const from = old.mcpServers[0],
    to = next.mcpServers[0];
  if (from?.name !== to?.name || from?.url !== to?.url)
    changes.push(
      'MCP server changed from ' +
        (from ? `${from.name} · ${from.url}` : 'none') +
        ' to ' +
        (to ? `${to.name} · ${to.url}` : 'none') +
        '.',
    );
  if (from?.credential !== to?.credential)
    changes.push(`Credential changed from ${from?.credential ?? 'none'} to ${to?.credential ?? 'none'}.`);
  if (old.author !== next.author) changes.push(`Publisher changed from ${old.author} to ${next.author}.`);
  if (old.name !== next.name || old.description !== next.description)
    changes.push('Name or description changed.');
  if (JSON.stringify(old.requires) !== JSON.stringify(next.requires)) changes.push('Requirements changed.');
  if (old.instructions !== next.instructions) changes.push('Instructions changed.');
  if (JSON.stringify(old.skills) !== JSON.stringify(next.skills))
    changes.push(`Bundled skills changed (${old.skills.length} → ${next.skills.length}).`);
  return changes.length ? changes : ['Only the version changed.'];
}

export function matchesReleaseKit(m: PluginManifest) {
  return JSON.stringify(m) === JSON.stringify(releaseKit);
}

export function forkPlugin(m: PluginManifest): PluginManifest {
  return {
    ...m,
    id: `${m.id.slice(0, 55).replace(/-$/, '')}-copy`,
    name: `${m.name.slice(0, 74)} copy`,
    version: '1.0.0',
    author: 'Local',
    mcpServers: m.mcpServers.map((s) => ({ ...s, name: `${s.name.slice(0, 55)}-copy` })),
  };
}
