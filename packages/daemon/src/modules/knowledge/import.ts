import {
  CONNECTOR_NAME_RE,
  type Connector,
  connectorEndpoint,
  HUB_MCP_NAME,
  type McpImportDraft,
  setupCommandProblem,
} from '@aieditor/shared';
import { cliConfigs, isObj } from './configSources.ts';
import { transportOf } from './tools.ts';

const providers = ['codex', 'claude', 'gemini'] as const;
const fieldNames = (value: unknown) => (isObj(value) ? Object.keys(value) : []);
const listNames = (value: unknown) =>
  Array.isArray(value) ? value.filter((s): s is string => typeof s === 'string') : [];
const sameArgs = (a: unknown, b: string[] | undefined) =>
  a === undefined
    ? !b?.length
    : Array.isArray(a) && a.length === (b?.length ?? 0) && a.every((arg, i) => arg === b?.[i]);

function safeUrl(value: string | undefined): string | undefined {
  const url = value && URL.parse(value);
  // A token can be in any segment, including the path. Copy only ordinary MCP routes.
  return url &&
    ['https:', 'http:'].includes(url.protocol) &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    /^\/(?:api\/)?(?:mcp|sse)?\/?$/i.test(url.pathname) &&
    !value.includes('$')
    ? url.href
    : undefined;
}

export async function discoverMcpImports(
  repoPath: string | undefined,
  installed: Connector[],
): Promise<McpImportDraft[]> {
  const configured = await Promise.all(
    providers.map(async (provider) => ({
      provider,
      sources: await cliConfigs(provider, repoPath),
    })),
  );
  const out: McpImportDraft[] = [];
  for (const { provider, sources } of configured) {
    for (const { source, scope, servers, disabled } of sources) {
      if (!isObj(servers)) continue;
      for (const [originalName, entry] of Object.entries(servers)) {
        if (!isObj(entry)) continue;
        const name = originalName
          .replace(/[^\w-]/g, '-')
          .replace(/^[-_]+/, '')
          .slice(0, 64);
        if (!CONNECTOR_NAME_RE.test(name) || name.toLowerCase() === HUB_MCP_NAME.toLowerCase()) continue;
        const transport = transportOf(entry, provider === 'codex');
        if (transport === 'unknown') continue;
        const local = transport === 'stdio';
        const rawCommand = typeof entry.command === 'string' ? entry.command : undefined;
        const rawUrl =
          typeof entry.httpUrl === 'string'
            ? entry.httpUrl
            : typeof entry.url === 'string'
              ? entry.url
              : undefined;
        // Arbitrary arguments, runnable paths and working-directory overrides require re-entry.
        const command =
          local &&
          rawCommand &&
          /^[A-Za-z0-9][\w.-]{0,127}$/.test(rawCommand) &&
          sameArgs(entry.args, []) &&
          entry.cwd === undefined &&
          !setupCommandProblem([rawCommand])
            ? rawCommand
            : undefined;
        const url = local ? undefined : safeUrl(rawUrl);
        const keys = local
          ? [...fieldNames(entry.env), ...listNames(entry.env_vars)]
          : [
              ...fieldNames(entry.headers),
              ...fieldNames(entry.http_headers),
              ...fieldNames(entry.env_http_headers),
              ...(typeof entry.bearer_token_env_var === 'string' ? ['Authorization'] : []),
            ];
        const keyPattern = local ? /^[A-Za-z_][\w]{0,255}$/ : /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,256}$/;
        const endpoint = connectorEndpoint(rawUrl);
        const matchingServers = installed
          .filter((c) =>
            local
              ? c.transport === 'stdio' &&
                !!rawCommand &&
                c.command === rawCommand &&
                sameArgs(entry.args, c.args)
              : !!endpoint && connectorEndpoint(c.url) === endpoint,
          )
          .map((c) => c.name);
        out.push({
          provider,
          scope,
          // Read labels for known sources without returning a user's configuration directory path.
          source: source.split(/[\\/]/).at(-1) ?? source,
          name,
          transport,
          enabled: entry.enabled !== false && entry.disabled !== true && !disabled?.has(originalName),
          ...(command ? { command } : {}),
          ...(url ? { url } : {}),
          keys: [...new Set(keys.filter((key) => keyPattern.test(key)))],
          matchingServers,
        });
        if (out.length === 256) return out;
      }
    }
  }
  return out;
}
