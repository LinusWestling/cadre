/* ---------------- connectors: MCP servers available to chats and automation drafts ---------------- */

export const CONNECTOR_TRANSPORTS = ['stdio', 'http', 'sse'] as const;
export type ConnectorTransport = (typeof CONNECTOR_TRANSPORTS)[number];

/** Letters, digits, `_` and `-`: the name becomes part of each tool's name in the CLIs (`mcp__<name>__<tool>`). */
export const CONNECTOR_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** Words that only a shell understands. `;` `<` `>` are left out: they can be a server's literal argument. */
const SHELL_WORDS = ['&&', '||', '|'];
const INSTALLERS: readonly (readonly string[])[] = [
  ['npm', 'i'],
  ['npm', 'install'],
  ['npm', 'add'],
  ['pnpm', 'add'],
  ['pnpm', 'install'],
  ['yarn', 'add'],
  ['yarn', 'global'],
  ['bun', 'add'],
  ['bun', 'install'],
  ['pip', 'install'],
  ['pip3', 'install'],
  ['pipx', 'install'],
  ['uv', 'tool', 'install'],
  ['uv', 'pip', 'install'],
  ['brew', 'install'],
  ['cargo', 'install'],
  ['go', 'install'],
  ['curl'],
  ['wget'],
  ['sudo'],
];

/**
 * Why these words (program, then arguments) cannot be a server's start command, or null. A connector's command
 * is started directly, without a shell, at every session start: a line that chains commands or installs
 * something is a one-time setup step for a terminal.
 */
export function setupCommandProblem(words: readonly string[]): string | null {
  const shell = words.find((w) => SHELL_WORDS.includes(w) || /^(&&|\|\|)|(&&|\|\|)$/.test(w));
  if (shell)
    return `This is a setup line for a terminal (it has “${shell.match(/&&|\|\||\|/)?.[0] ?? shell}” in it), not a server’s start command. Run it once in the terminal instead.`;
  // `/usr/local/bin/npm --global install x` is `npm install`: the program's name, then its first plain words.
  const program = (words[0] ?? '').split(/[\\/]/).pop()?.toLowerCase() ?? '';
  const plain = words
    .slice(1)
    .filter((w) => !w.startsWith('-'))
    .map((w) => w.toLowerCase());
  const installer = INSTALLERS.find((i) => i[0] === program && i.slice(1).every((w, n) => plain[n] === w));
  if (installer)
    return `“${installer.join(' ')}” installs or downloads something; it does not run a server. Run it once in the terminal instead.`;
  return null;
}

/** What a test of one connector found. `message` and `hint` are plain sentences for the user. */
export interface ConnectorCheck {
  ok: boolean;
  kind: 'ok' | 'not_found' | 'exited' | 'no_answer' | 'not_mcp' | 'sign_in' | 'refused' | 'unreachable';
  message: string;
  /** What to do about it, or what the server itself said. */
  hint?: string;
  /** The server's own name, when it gave one. */
  server?: string;
  /** The tools the server offers; null when they could not be listed. */
  tools: string[] | null;
}

/**
 * One MCP server the user connected in the app, as clients see it. The values of `env` and `headers` can be
 * API keys, so they stay in the daemon: clients get the names only.
 */
export interface Connector {
  /** Opaque configuration revision, supplied to desktop clients only. */
  revision?: string;
  /** Bundled servers are managed only through their plugin. */
  plugin?: { id: string; revision: string };
  automation?: boolean;
  name: string;
  enabled: boolean;
  transport: ConnectorTransport;
  /** stdio: the program to run and its arguments. */
  command?: string;
  args?: string[];
  /** http / sse: the server's address. */
  url?: string;
  /** Names of the environment variables (stdio) the server is started with. */
  env: string[];
  /** Names of the request headers (http / sse) sent to the server. */
  headers: string[];
}

type LaunchConfig = Pick<
  Connector,
  'transport' | 'command' | 'args' | 'url' | 'plugin' | 'enabled' | 'automation'
>;

/** The daemon rechecks the same grant and server configuration that the picker displayed. */
export function canLaunchConnector(c: LaunchConfig, scope: 'chat' | 'automation'): boolean {
  if (scope === 'automation' ? c.plugin || !c.automation : !c.enabled) return false;
  // Older configurations can contain installer commands. Never execute one at session start.
  return c.transport === 'stdio'
    ? !!c.command && !setupCommandProblem([c.command, ...(c.args ?? [])])
    : !!c.url;
}

export function automationConnectorNames(connectors: readonly Connector[]) {
  return connectors.filter((c) => canLaunchConnector(c, 'automation')).map((c) => c.name);
}

/** Identity of a remote endpoint for duplicate review, including HTTP/SSE aliases. */
export function connectorEndpoint(value: string | undefined): string | undefined {
  const url = value && URL.parse(value);
  if (!url || !['http:', 'https:'].includes(url.protocol)) return undefined;
  return (url.origin + url.pathname.replace(/\/+$/, '')).toLowerCase();
}

/** Phone metadata has no endpoint, command, argument or credential fields. */
export function connectorSummary(c: Connector): Connector {
  return {
    name: c.name,
    enabled: c.enabled,
    transport: c.transport,
    ...(c.plugin ? { plugin: c.plugin } : {}),
    env: [],
    headers: [],
  };
}
