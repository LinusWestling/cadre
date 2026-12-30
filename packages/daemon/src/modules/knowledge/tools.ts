import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type AgentToolsInfo,
  APP_NAME,
  type BackendId,
  type BuiltinTool,
  type Connector,
  HUB_MCP_NAME,
  type McpServerInfo,
} from '@aieditor/shared';
import { claudeConfigDir, homeDir } from '../../core/paths.ts';
import { claudePlugins, pluginMcpServers } from '../skills/index.ts';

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

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

async function readJson(file: string): Promise<Json | null> {
  try {
    const v = JSON.parse(await readFile(file, 'utf8')) as unknown;
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
}

function transportOf(e: Json): McpServerInfo['transport'] {
  const t = e.type;
  if (t === 'stdio' || t === 'http' || t === 'sse') return t;
  if (typeof e.httpUrl === 'string') return 'http';
  // Claude always names the type of a URL server; Gemini's plain `url` is SSE (`httpUrl` is HTTP).
  if (typeof e.url === 'string') return 'sse';
  if (typeof e.command === 'string') return 'stdio';
  return 'unknown';
}

/** Server entries of an `mcpServers` map: names and transport only (never env, headers or args). */
/** The command's program name or the URL's host: enough to tell servers apart, nothing secret. */
function detailOf(e: Json): string | undefined {
  const url = typeof e.url === 'string' ? e.url : typeof e.httpUrl === 'string' ? e.httpUrl : undefined;
  if (url) {
    try {
      return new URL(url.replace(/\$\{[^}]*\}/g, 'x')).host;
    } catch {
      return undefined;
    }
  }
  if (typeof e.command === 'string') {
    const prog = path.basename(e.command);
    // `npx some-server` / `uvx some-server`: the package says more than the runner.
    const first = Array.isArray(e.args)
      ? e.args.find((a) => typeof a === 'string' && !a.startsWith('-'))
      : undefined;
    return ['npx', 'uvx', 'bunx', 'pnpm', 'node', 'python', 'python3', 'deno'].includes(prog) &&
      typeof first === 'string'
      ? `${prog} ${path.basename(first)}`
      : prog;
  }
  return undefined;
}

function servers(
  map: unknown,
  source: string,
  scope: McpServerInfo['scope'],
  disabled: ReadonlySet<string> = new Set(),
): McpServerInfo[] {
  if (!isObj(map)) return [];
  return Object.entries(map)
    .filter(([, e]) => isObj(e))
    .map(([name, e]) => {
      const d = detailOf(e as Json);
      return {
        name,
        transport: transportOf(e as Json),
        source,
        scope,
        ...(d ? { detail: d } : {}),
        ...(disabled.has(name) || (e as Json).disabled === true ? { disabled: true } : {}),
      };
    });
}

const tilde = (p: string, home: string) => (p.startsWith(home) ? `~${p.slice(home.length)}` : p);

async function claudeServers(repoPath: string | undefined, files: string[]): Promise<McpServerInfo[]> {
  const home = homeDir();
  // `.claude.json` sits in the config dir when CLAUDE_CONFIG_DIR moves it, else in the home folder.
  const cfgFile = process.env.CLAUDE_CONFIG_DIR
    ? path.join(claudeConfigDir(), '.claude.json')
    : path.join(home, '.claude.json');
  const cfg = await readJson(cfgFile);
  const out: McpServerInfo[] = [];
  if (cfg) {
    files.push(cfgFile);
    out.push(...servers(cfg.mcpServers, tilde(cfgFile, home), 'user'));
  }
  if (repoPath) {
    const proj = isObj(cfg?.projects) ? (cfg.projects as Json)[repoPath] : undefined;
    const p = isObj(proj) ? proj : {};
    out.push(...servers(p.mcpServers, `${tilde(cfgFile, home)} · this repo`, 'repo'));
    const off = new Set(Array.isArray(p.disabledMcpjsonServers) ? p.disabledMcpjsonServers.map(String) : []);
    const mcpJson = path.join(repoPath, '.mcp.json');
    const shared = await readJson(mcpJson);
    if (shared) {
      files.push(mcpJson);
      out.push(...servers(shared.mcpServers, '.mcp.json', 'repo', off));
    }
  }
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

/** `[mcp_servers.name]` tables of Codex's config.toml (a small reader: names, transport, enabled). */
export function codexServersFromToml(toml: string, source: string): McpServerInfo[] {
  const out: McpServerInfo[] = [];
  let cur: McpServerInfo | null = null;
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim();
    const head = /^\[([^\]]+)\]$/.exec(line);
    if (head) {
      const m = /^mcp_servers\.(?:"([^"]+)"|([A-Za-z0-9_-]+))$/.exec((head[1] ?? '').trim());
      cur = m ? { name: (m[1] ?? m[2]) as string, transport: 'unknown', source, scope: 'user' } : null;
      if (cur) out.push(cur);
      continue;
    }
    if (!cur) continue;
    if (/^command\s*=/.test(line)) cur.transport = 'stdio';
    else if (/^url\s*=/.test(line)) cur.transport = 'http';
    else if (/^enabled\s*=\s*false\b/.test(line)) cur.disabled = true;
  }
  return out;
}

async function codexServers(files: string[]): Promise<McpServerInfo[]> {
  const home = homeDir();
  const file = path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'config.toml');
  try {
    const text = await readFile(file, 'utf8');
    files.push(file);
    return codexServersFromToml(text, tilde(file, home));
  } catch {
    return [];
  }
}

async function geminiServers(repoPath: string | undefined, files: string[]): Promise<McpServerInfo[]> {
  const home = homeDir();
  const out: McpServerInfo[] = [];
  const user = path.join(home, '.gemini', 'settings.json');
  const u = await readJson(user);
  if (u) {
    files.push(user);
    out.push(...servers(u.mcpServers, tilde(user, home), 'user'));
  }
  if (repoPath) {
    const repo = path.join(repoPath, '.gemini', 'settings.json');
    const r = await readJson(repo);
    if (r) {
      files.push(repo);
      out.push(...servers(r.mcpServers, '.gemini/settings.json', 'repo'));
    }
  }
  return out;
}

/** A connector from Settings: the app hands it to every harness. */
function connectorInfo(c: Connector): McpServerInfo {
  const d = detailOf({ command: c.command, args: c.args, url: c.url });
  return {
    name: c.name,
    transport: c.transport,
    source: `connected in ${APP_NAME}`,
    scope: 'app',
    ...(d ? { detail: d } : {}),
    ...(c.enabled ? {} : { disabled: true }),
  };
}

/** What one harness can use: built-ins from the table, MCP servers from its own config files. */
export async function agentTools(
  backend: BackendId,
  repoPath: string | undefined,
  connectors: Connector[] = [],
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
  else if (backend === 'codex-acp') mcp = await codexServers(files);
  else if (backend === 'gemini-cli-acp' || backend === 'antigravity-acp')
    mcp = await geminiServers(repoPath, files);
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
      ...connectors.map(connectorInfo),
      ...[...byName.values()].filter((s) => s.name !== HUB_MCP_NAME),
    ],
    configFiles: files,
    ...(note ? { note } : {}),
  };
}
