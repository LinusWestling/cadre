import {
  CONNECTOR_NAME_RE,
  type Connector,
  type ConnectorCheck,
  type ConnectorTransport,
  type MethodParams,
  setupCommandProblem,
} from '@aieditor/shared';

/** One environment variable (stdio) or request header (http / sse) in the form. */
export interface SecretRow {
  key: string;
  value: string;
  /** The daemon already stores a value under this name; an empty field keeps it. */
  kept: boolean;
  /** From a known service: what the value is in the user's words ("API key") and where to get it. */
  label?: string;
  hint?: string;
  /** Put in front of the typed value when it is not there yet (`Bearer `). */
  prefix?: string;
}

export interface ConnectorDraft {
  name: string;
  enabled: boolean;
  transport: ConnectorTransport;
  /** The whole command line, e.g. `npx -y some-server`. */
  command: string;
  url: string;
  secrets: SecretRow[];
}

export const EMPTY_DRAFT: ConnectorDraft = {
  name: '',
  enabled: true,
  transport: 'stdio',
  command: '',
  url: '',
  secrets: [],
};

/** Split a command line into words; single and double quotes keep spaces together. */
export function splitCommand(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote = '';
  let open = false;
  for (const ch of line.trim()) {
    if (quote) {
      if (ch === quote) quote = '';
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      open = true;
    } else if (/\s/.test(ch)) {
      if (cur || open) out.push(cur);
      cur = '';
      open = false;
    } else cur += ch;
  }
  if (cur || open) out.push(cur);
  return out;
}

export function joinCommand(command: string, args: readonly string[] = []): string {
  return [command, ...args]
    .map((w) => (w === '' || /[\s"']/.test(w) ? `"${w.replace(/"/g, "'")}"` : w))
    .join(' ');
}

export function draftOf(c: Connector): ConnectorDraft {
  return {
    name: c.name,
    enabled: c.enabled,
    transport: c.transport,
    command: c.command ? joinCommand(c.command, c.args) : '',
    url: c.url ?? '',
    secrets: (c.transport === 'stdio' ? c.env : c.headers).map((key) => ({ key, value: '', kept: true })),
  };
}

/** Why the draft cannot be saved yet, or null. `taken`: the names of the other connectors. */
export function draftProblem(d: ConnectorDraft, taken: readonly string[] = []): string | null {
  const name = d.name.trim();
  if (!name) return 'Give it a name.';
  if (!CONNECTOR_NAME_RE.test(name)) return 'The name can have letters, digits, - and _.';
  if (taken.some((t) => t.toLowerCase() === name.toLowerCase())) return 'Another connector has that name.';
  if (d.transport === 'stdio') {
    const words = splitCommand(d.command);
    if (!words.length) return 'Enter the command that starts the server.';
    const setup = setupCommandProblem(words);
    if (setup) return setup;
  } else if (!/^https?:\/\/\S+$/i.test(d.url.trim())) return 'Enter the server’s address (https://…).';
  const rows = d.secrets.filter((r) => r.key.trim() || r.value);
  if (rows.some((r) => !r.key.trim())) return 'A value has no name.';
  const empty = rows.find((r) => !r.kept && !r.value.trim());
  if (empty)
    return `Enter ${empty.label ? `the ${empty.label.toLowerCase()}` : `a value for ${empty.key.trim()}`}.`;
  return null;
}

const NOT_A_SERVER = [
  'login',
  'logout',
  'auth',
  'init',
  'install',
  'setup',
  'add',
  '--help',
  '-h',
  '--version',
];

/** Something that will probably not work, said before the test: the draft can still be saved. */
export function draftWarning(d: ConnectorDraft): string | null {
  if (d.transport === 'stdio') {
    const words = splitCommand(d.command);
    const odd = words.slice(1).find((w) => NOT_A_SERVER.includes(w.toLowerCase()));
    if (odd && !words.includes('mcp'))
      return `“${odd}” looks like a one-time setup step, not the command that runs the server. The service’s docs show the server command next to “mcpServers” or “command”.`;
    return null;
  }
  const url = d.url.trim();
  if (/^http:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/i.test(url))
    return 'This address is not encrypted (http). Keys sent to it can be read on the way.';
  return null;
}

/** A service people often connect, with what it needs filled in. */
export interface ConnectorPreset {
  id: string;
  label: string;
  about: string;
  draft: ConnectorDraft;
}

const preset = (
  id: string,
  label: string,
  about: string,
  d: Partial<ConnectorDraft>,
  secrets: Array<Omit<SecretRow, 'value' | 'kept'>> = [],
): ConnectorPreset => ({
  id,
  label,
  about,
  draft: {
    ...EMPTY_DRAFT,
    name: id,
    ...d,
    secrets: secrets.map((r) => ({ ...r, value: '', kept: false })),
  },
});

export const PRESETS: readonly ConnectorPreset[] = [
  preset(
    '21st',
    '21st.dev',
    'UI components and design inspiration',
    { transport: 'http', url: 'https://21st.dev/api/mcp' },
    [{ key: 'x-api-key', label: 'API key', hint: 'Create one at 21st.dev/mcp and paste it here.' }],
  ),
  preset('context7', 'Context7', 'Up-to-date docs for libraries. No key needed', {
    transport: 'http',
    url: 'https://mcp.context7.com/mcp',
  }),
  preset(
    'github',
    'GitHub',
    'Issues, pull requests and code on GitHub',
    { transport: 'http', url: 'https://api.githubcopilot.com/mcp/' },
    [
      {
        key: 'Authorization',
        label: 'Personal access token',
        hint: 'Create one under GitHub → Settings → Developer settings → Personal access tokens.',
        prefix: 'Bearer ',
      },
    ],
  ),
  preset('playwright', 'Playwright', 'Lets agents drive a browser. No key needed', {
    transport: 'stdio',
    command: 'npx -y @playwright/mcp@latest',
  }),
];

/** One line for a test result: what the row and the form show. */
export function checkSummary(c: ConnectorCheck): string {
  if (!c.ok) return c.message;
  const who = c.server ? `Connected to ${c.server}` : 'Connected';
  if (c.tools === null) return `${who}.`;
  if (!c.tools.length) return `${who}, but it offers no tools yet.`;
  return `${who}: ${c.tools.length} ${c.tools.length === 1 ? 'tool' : 'tools'}.`;
}

/** A row's plain description of how the server is reached. */
export function connectorKind(c: Pick<Connector, 'transport'>): string {
  return c.transport === 'stdio' ? 'Runs on this computer' : 'On the web';
}

/** `connectors.save` params: an empty field of a stored value is sent as `null` (keep it). */
export function toSaveParams(d: ConnectorDraft, replaces?: string): MethodParams<'connectors.save'> {
  const values: Record<string, string | null> = {};
  for (const r of d.secrets) {
    const key = r.key.trim();
    if (!key) continue;
    const value = r.value.trim();
    if (r.kept && !value) values[key] = null;
    else
      values[key] =
        r.prefix && !value.toLowerCase().startsWith(r.prefix.trim().toLowerCase()) ? r.prefix + value : value;
  }
  const [command = '', ...args] = splitCommand(d.command);
  return {
    ...(replaces ? { replaces } : {}),
    connector: {
      name: d.name.trim(),
      enabled: d.enabled,
      transport: d.transport,
      ...(d.transport === 'stdio' ? { command, args, env: values } : { url: d.url.trim(), headers: values }),
    },
  };
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const isServer = (v: unknown): v is Json =>
  isObj(v) && (typeof v.command === 'string' || typeof v.url === 'string' || typeof v.httpUrl === 'string');
const safeName = (s: string) =>
  s
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^[-_]+|-+$/g, '')
    .slice(0, 64);
const rows = (v: unknown): SecretRow[] =>
  isObj(v)
    ? Object.entries(v)
        .filter((e): e is [string, string] => typeof e[1] === 'string')
        .map(([key, value]) => ({ key, value, kept: false }))
    : [];

const RUNNERS = ['npx', 'uvx', 'bunx', 'pnpm', 'dlx', 'node', 'python', 'python3', 'deno', 'run', 'docker'];
/** `npx -y @scope/some-server@latest` → `some-server`. */
function nameFromCommand(words: string[]): string {
  const word = words.find((w) => !w.startsWith('-') && !RUNNERS.includes(w)) ?? words[0] ?? '';
  const base = word.split('/').pop() ?? word;
  return safeName(base.replace(/@[^@/]*$/, '').replace(/\.[cm]?[jt]s$|\.py$/, ''));
}

/**
 * Fill the form from what server READMEs give you to copy: a JSON config (`{"mcpServers": {"name": {…}}}`,
 * one `"name": {…}` entry or the bare `{…}`), a command line, or an address. Null: not something we can read.
 */
export function parseSnippet(text: string): ConnectorDraft | null {
  const t = text.trim();
  if (!t) return null;
  if (/^https?:\/\/\S+$/i.test(t)) {
    let host = '';
    try {
      host = new URL(t).hostname.replace(/^(mcp|api|www)\./, '').split('.')[0] ?? '';
    } catch {
      return null;
    }
    return { ...EMPTY_DRAFT, name: safeName(host), transport: 'http', url: t };
  }
  if (/^["{[]/.test(t)) {
    let json: unknown;
    try {
      json = JSON.parse(t.startsWith('{') ? t : `{${t.replace(/,\s*$/, '')}}`);
    } catch {
      return null;
    }
    if (!isObj(json)) return null;
    const map = isObj(json.mcpServers) ? json.mcpServers : isObj(json.servers) ? json.servers : json;
    const found: [string, Json] | undefined = isServer(map)
      ? ['', map]
      : (Object.entries(map).find((e): e is [string, Json] => isServer(e[1])) ?? undefined);
    if (!found) return null;
    const [name, s] = found;
    if (typeof s.command === 'string') {
      const args = Array.isArray(s.args) ? s.args.filter((a): a is string => typeof a === 'string') : [];
      return {
        ...EMPTY_DRAFT,
        name: safeName(name) || nameFromCommand([s.command, ...args]),
        command: joinCommand(s.command, args),
        secrets: rows(s.env),
      };
    }
    const url = String(s.url ?? s.httpUrl);
    return {
      ...EMPTY_DRAFT,
      name: safeName(name) || (parseSnippet(url)?.name ?? ''),
      transport: s.type === 'sse' ? 'sse' : 'http',
      url,
      secrets: rows(s.headers),
    };
  }
  if (t.includes('\n')) return null;
  const words = splitCommand(t);
  // `claude mcp add name -- npx …` and the like: the server's command is what follows `--`.
  const cut = words.indexOf('--');
  const cmd = cut >= 0 ? words.slice(cut + 1) : words;
  if (!cmd.length) return null;
  // `npm i -g some-cli && some-cli login`: a setup line for a terminal, not a server (see `pastedSetup`).
  if (setupCommandProblem(words) || setupCommandProblem(cmd)) return null;
  return { ...EMPTY_DRAFT, name: nameFromCommand(cmd), command: joinCommand(cmd[0] as string, cmd.slice(1)) };
}

/**
 * Pasted text that is a one-time setup line for a terminal (`npm i -g some-cli && some-cli login`), with
 * what to tell the user; null when it is something else.
 */
export function pastedSetup(text: string): string | null {
  const t = text.trim();
  if (!t || t.includes('\n') || /^["{[]/.test(t) || /^https?:\/\//i.test(t)) return null;
  const words = splitCommand(t);
  const cut = words.indexOf('--');
  return setupCommandProblem(words) || setupCommandProblem(cut >= 0 ? words.slice(cut + 1) : words)
    ? 'That is a setup line for a terminal, not a server. Run it once in the terminal (the >_ button in the top bar). If it installs a command-line tool, your agents can use that tool right away and no connector is needed. Add a connector only if the docs also give a server address or an “mcpServers” block.'
    : null;
}

/** What a row shows under the name: the command or the host, never a value. */
export function connectorDetail(c: Connector): string {
  if (c.transport === 'stdio') return joinCommand(c.command ?? '', c.args);
  try {
    return new URL(c.url ?? '').host;
  } catch {
    return c.url ?? '';
  }
}
