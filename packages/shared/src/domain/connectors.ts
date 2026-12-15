/* ---------------- connectors: MCP servers the app adds to every agent session ---------------- */

export const CONNECTOR_TRANSPORTS = ['stdio', 'http', 'sse'] as const;
export type ConnectorTransport = (typeof CONNECTOR_TRANSPORTS)[number];

/** Letters, digits, `_` and `-`: the name becomes part of each tool's name in the CLIs (`mcp__<name>__<tool>`). */
export const CONNECTOR_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const SHELL_WORDS = ['&&', '||', '|', ';', '>', '>>', '<'];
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
  ['uv', 'tool'],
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
  const shell = words.find((w) => SHELL_WORDS.includes(w) || /^(&&|\|\||;)|(&&|\|\||;)$/.test(w));
  if (shell)
    return `This is a setup line for a terminal (it has “${shell.match(/&&|\|\||;|>>|[|<>]/)?.[0] ?? shell}” in it), not a server’s start command. Run it once in the terminal instead.`;
  const lower = words.map((w) => w.toLowerCase());
  const installer = INSTALLERS.find((i) => i.every((w, n) => lower[n] === w));
  if (installer)
    return `“${words.slice(0, Math.max(2, installer.length)).join(' ')}” installs or downloads something; it does not run a server. Run it once in the terminal instead.`;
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
