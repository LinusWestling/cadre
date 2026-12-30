import path from 'node:path';
import {
  type AgentToolsInfo,
  APP_NAME,
  type BackendId,
  type BuiltinTool,
  type Connector,
  HUB_MCP_NAME,
  type McpServerInfo,
  readMcpToml,
} from '@aieditor/shared';
import { claudeConfigDir } from '../../core/paths.ts';
import { claudePlugins, pluginMcpServers } from '../skills/index.ts';
import { type ConfigSource, claudeConfigs, cliConfigs, isObj, type Json } from './configSources.ts';

/**
 * Built-in tools per CLI. No CLI lists them on request, so this is aieditor's table for the versions
 * it was written against (the UI says so). Empty: not known for that CLI yet.
 */
const CLAUDE: BuiltinTool[] = [
  { name: 'Bash', about: 'Runs shell commands in the session’s folder (asks first unless allowed).' },
  { name: 'Read', about: 'Reads a file, including images, PDFs and notebooks.' },
  { name: 'Edit', about: 'Replaces exact text in a file.' },
  { name: 'Write', about: 'Creates or overwrites a whole file.' },
  { name: 'Glob', about: 'Finds files by name pattern, e.g. src/**/*.ts.' },
  { name: 'Grep', about: 'Searches file contents with a regular expression (ripgrep).' },
  { name: 'WebFetch', about: 'Fetches a web page and reads it.' },
  { name: 'WebSearch', about: 'Searches the web.' },
  { name: 'Agent', about: 'Starts a sub-agent inside this session for a side task (shown as a sub-agent).' },
  { name: 'TodoWrite', about: 'Keeps the task list you see in the chat.' },
  { name: 'NotebookEdit', about: 'Edits cells of a Jupyter notebook.' },
  { name: 'Skill', about: 'Loads a skill’s instructions when the task matches its description.' },
  { name: 'BashOutput', about: 'Reads the output of a shell command running in the background.' },
  { name: 'KillShell', about: 'Stops a background shell command.' },
  { name: 'ExitPlanMode', about: 'Presents the plan for approval when in Plan mode.' },
];
const GEMINI: BuiltinTool[] = [
  { name: 'read_file', about: 'Reads a file.' },
  { name: 'read_many_files', about: 'Reads several files or a glob at once.' },
  { name: 'write_file', about: 'Creates or overwrites a file.' },
  { name: 'replace', about: 'Replaces text in a file.' },
  { name: 'list_directory', about: 'Lists a folder.' },
  { name: 'glob', about: 'Finds files by name pattern.' },
  { name: 'search_file_content', about: 'Searches file contents with a regular expression.' },
  { name: 'run_shell_command', about: 'Runs a shell command (asks first unless allowed).' },
  { name: 'web_fetch', about: 'Fetches a web page and reads it.' },
  { name: 'google_web_search', about: 'Searches the web with Google.' },
  { name: 'save_memory', about: 'Saves a fact to ~/.gemini/GEMINI.md for later sessions.' },
];
export const BUILTIN: Record<BackendId, BuiltinTool[]> = {
  'claude-native': CLAUDE,
  'claude-acp': CLAUDE,
  'codex-acp': [
    { name: 'shell', about: 'Runs shell commands in the sandbox (asks first outside it).' },
    { name: 'apply_patch', about: 'Edits files by applying a patch.' },
    { name: 'update_plan', about: 'Keeps the step list you see in the chat.' },
    { name: 'view_image', about: 'Looks at an image file.' },
    { name: 'web_search', about: 'Searches the web (when turned on).' },
  ],
  'gemini-cli-acp': GEMINI,
  'antigravity-acp': GEMINI,
  'kimi-acp': [],
  'minimax-acp': [],
  'grok-acp': [],
  'muse-acp': [],
  'copilot-acp': [],
  'mistral-acp': [],
};

export function transportOf(e: Json, codex = false): McpServerInfo['transport'] {
  const t = e.type;
  if (t === 'stdio' || t === 'http' || t === 'sse') return t;
  if (typeof e.httpUrl === 'string') return 'http';
  // Claude always names the type of a URL server; Gemini's plain `url` is SSE (`httpUrl` is HTTP).
  if (typeof e.url === 'string') return codex ? 'http' : 'sse';
  if (typeof e.command === 'string') return 'stdio';
  return 'unknown';
}

/** Only the program name or the URL host. Config arguments may contain credentials. */
function detailOf(e: Json): string | undefined {
  const url = typeof e.url === 'string' ? e.url : typeof e.httpUrl === 'string' ? e.httpUrl : undefined;
  if (url) return URL.parse(url)?.host;
  if (typeof e.command === 'string') {
    const program = path.basename(e.command);
    if (/^[\w.-]+$/.test(program)) return program;
  }
  return undefined;
}

function servers(
  map: unknown,
  source: string,
  scope: McpServerInfo['scope'],
  disabled: ReadonlySet<string> = new Set(),
  codex = false,
): McpServerInfo[] {
  if (!isObj(map)) return [];
  return Object.entries(map)
    .filter(([, e]) => isObj(e))
    .map(([name, e]) => {
      const d = codex ? undefined : detailOf(e as Json);
      return {
        name,
        transport: transportOf(e as Json, codex),
        source,
        scope,
        ...(d ? { detail: d } : {}),
        ...(disabled.has(name) || (e as Json).disabled === true || (e as Json).enabled === false
          ? { disabled: true }
          : {}),
      };
    });
}

function fromSources(sources: ConfigSource[], files: string[], codex = false) {
  files.push(...new Set(sources.map((source) => source.file)));
  return sources.flatMap(({ servers: map, source, scope, disabled }) =>
    servers(map, source, scope, disabled, codex),
  );
}

async function claudeServers(repoPath: string | undefined, files: string[]): Promise<McpServerInfo[]> {
  const { cfg, sources } = await claudeConfigs(repoPath);
  const out = fromSources(sources, files);
  // Plugins that are turned on bring their own servers (Claude names them plugin:<plugin>:<server>).
  for (const pl of await claudePlugins(claudeConfigDir(), repoPath)) {
    for (const s of servers(await pluginMcpServers(pl), `plugin ${pl.name}`, 'plugin'))
      out.push({ ...s, name: s.name === pl.name ? s.name : `${pl.name}:${s.name}` });
  }
  // The Chrome extension's server is built into Claude Code and on when the user turned it on.
  if (cfg?.claudeInChromeDefaultEnabled === true)
    out.push({
      name: 'claude-in-chrome',
      transport: 'stdio',
      source: 'built into Claude Code',
      scope: 'user',
      detail: 'Chrome extension',
    });
  // claude.ai connectors live on the account, not on disk: Claude Code records the ones it has used.
  const cloud = Array.isArray(cfg?.claudeAiMcpEverConnected) ? cfg.claudeAiMcpEverConnected : [];
  for (const n of cloud)
    if (typeof n === 'string')
      out.push({
        name: n.replace(/^claude\.ai\s+/, ''),
        transport: 'http',
        source: 'claude.ai connector',
        scope: 'cloud',
        detail: 'One you have used. Managed on claude.ai → Settings → Connectors',
      });
  return out;
}

/** The public view of the same TOML tables used for import. */
export function codexServersFromToml(toml: string, source: string): McpServerInfo[] {
  return servers(Object.fromEntries(readMcpToml(toml)), source, 'user', undefined, true);
}

/** A connector from Settings: the app hands it to every harness. */
function connectorInfo(c: Connector, supports?: RemoteMcpSupport): McpServerInfo {
  let d = detailOf({ command: c.command, url: c.url });
  if (c.transport === 'stdio' && c.command === 'npx') {
    const args = c.args ?? [];
    const packageName = args[args[0] === '-y' || args[0] === '--yes' ? 1 : 0];
    if (packageName && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(packageName)) {
      d = `npx ${packageName}`;
    }
  }
  const skipped = c.enabled && supports && c.transport !== 'stdio' && !supports[c.transport];
  return {
    name: c.name,
    transport: c.transport,
    source: c.plugin ? `${APP_NAME} plugin · ${c.plugin.id}` : `connected in ${APP_NAME}`,
    scope: 'app',
    ...(d ? { detail: d } : {}),
    ...(c.enabled ? {} : { disabled: true }),
    ...(skipped ? { skipped: true } : {}),
  };
}

type RemoteMcpSupport = { http: boolean; sse: boolean };

/** What one harness can use: built-ins from the table, MCP servers from its own config files. */
export async function agentTools(
  backend: BackendId,
  repoPath: string | undefined,
  connectors: Connector[] = [],
  supports?: RemoteMcpSupport,
): Promise<AgentToolsInfo> {
  const files: string[] = [];
  const hub: McpServerInfo = {
    name: HUB_MCP_NAME,
    transport: 'stdio',
    source: `added by ${APP_NAME}`,
    scope: 'app',
  };
  let mcp: McpServerInfo[] = [];
  let note: string | undefined;
  if (backend === 'claude-native' || backend === 'claude-acp') mcp = await claudeServers(repoPath, files);
  else if (backend === 'codex-acp') mcp = fromSources(await cliConfigs('codex', repoPath), files, true);
  else if (backend === 'gemini-cli-acp' || backend === 'antigravity-acp')
    mcp = fromSources(await cliConfigs('gemini', repoPath), files);
  else note = `${APP_NAME} does not read this CLI’s tool config yet.`;
  if (!BUILTIN[backend].length) note ??= 'Built-in tools are not listed for this CLI yet.';
  // A repo entry overrides a user entry of the same name (both CLIs resolve it that way).
  const byName = new Map<string, McpServerInfo>();
  for (const s of mcp)
    byName.set(`${s.scope === 'user' || s.scope === 'repo' ? 'cfg' : s.scope}:${s.name}`, s);
  return {
    backend,
    builtin: BUILTIN[backend],
    mcp: [
      hub,
      ...connectors.map((c) => connectorInfo(c, supports)),
      ...[...byName.values()].filter((s) => s.name !== HUB_MCP_NAME),
    ],
    configFiles: files,
    ...(note ? { note } : {}),
  };
}
