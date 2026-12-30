import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { type McpImportDraft, readMcpToml } from '@aieditor/shared';
import { claudeConfigDir, homeDir } from '../../core/paths.ts';

export type Json = Record<string, unknown>;
export const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

export interface ConfigSource {
  file: string;
  source: string;
  scope: 'user' | 'repo';
  servers: unknown;
  disabled?: ReadonlySet<string>;
}

const MAX_CONFIG_BYTES = 1024 * 1024;

async function readConfig(file: string): Promise<string | undefined> {
  try {
    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) return undefined;
      const buffer = Buffer.alloc(stat.size);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return buffer.toString('utf8', 0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

async function readJson(file: string): Promise<Json | undefined> {
  try {
    const v: unknown = JSON.parse((await readConfig(file)) ?? '');
    return isObj(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

export function configLabel(file: string): string {
  const home = homeDir();
  return file.startsWith(home + path.sep) ? `~${file.slice(home.length)}` : file;
}

export async function claudeConfigs(repoPath: string | undefined) {
  const file = path.join(process.env.CLAUDE_CONFIG_DIR ? claudeConfigDir() : homeDir(), '.claude.json');
  const cfg = await readJson(file);
  const sources: ConfigSource[] = [];
  if (cfg) sources.push({ file, source: configLabel(file), scope: 'user', servers: cfg.mcpServers });
  if (repoPath) {
    const proj = isObj(cfg?.projects) ? cfg.projects[repoPath] : undefined;
    const p = isObj(proj) ? proj : {};
    if (p.mcpServers)
      sources.push({
        file,
        source: `${configLabel(file)} · this repo`,
        scope: 'repo',
        servers: p.mcpServers,
      });
    const mcpJson = path.join(repoPath, '.mcp.json');
    const shared = await readJson(mcpJson);
    if (shared)
      sources.push({
        file: mcpJson,
        source: '.mcp.json',
        scope: 'repo',
        servers: shared.mcpServers,
        disabled: new Set(
          Array.isArray(p.disabledMcpjsonServers) ? p.disabledMcpjsonServers.map(String) : [],
        ),
      });
  }
  return { cfg, sources };
}

export async function cliConfigs(
  provider: McpImportDraft['provider'],
  repoPath?: string,
): Promise<ConfigSource[]> {
  if (provider === 'claude') return (await claudeConfigs(repoPath)).sources;
  const codex = provider === 'codex';
  const relative = codex ? '.codex/config.toml' : '.gemini/settings.json';
  const user =
    codex && process.env.CODEX_HOME
      ? path.join(process.env.CODEX_HOME, 'config.toml')
      : path.join(homeDir(), relative);
  const read = async (file: string, scope: ConfigSource['scope']): Promise<ConfigSource[]> => {
    const raw = codex ? await readConfig(file) : await readJson(file);
    if (raw === undefined) return [];
    return [
      {
        file,
        source: scope === 'repo' ? relative : configLabel(file),
        scope,
        servers: typeof raw === 'string' ? Object.fromEntries(readMcpToml(raw)) : raw.mcpServers,
      },
    ];
  };
  return [
    ...(await read(user, 'user')),
    ...(repoPath ? await read(path.join(repoPath, relative), 'repo') : []),
  ];
}
