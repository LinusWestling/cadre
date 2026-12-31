import {
  CONNECTOR_NAME_RE,
  type Connector,
  type ConnectorCheck,
  type ConnectorProposal,
  type ConnectorTransport,
  type MethodParams,
  readMcpToml,
  setupCommandProblem,
} from '@aieditor/shared';

/** One environment variable (stdio) or request header (http / sse) in the form. */
export interface SecretRow {
  key: string;
  value: string;
  /** The daemon already stores a value under this name; an empty field keeps it. */
  kept: boolean;
  /** Optional prefix used by a curated configuration. */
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
    .map((w) => (w === '' || /[\s"']/.test(w) ? `"${w.replaceAll('"', `"'"'"`)}"` : w))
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
  if (taken.some((t) => t.toLowerCase() === name.toLowerCase())) return 'That name is taken.';
  if (d.transport === 'stdio') {
    const words = splitCommand(d.command);
    if (!words.length) return 'Enter the command that starts the server.';
    const setup = setupCommandProblem(words);
    if (setup) return setup;
  } else if (!/^https?:\/\/\S+$/i.test(d.url.trim())) return 'Enter the server’s address (https://…).';
  const rows = d.secrets.filter((r) => r.key.trim() || r.value);
  if (rows.some((r) => !r.key.trim())) return 'A value has no name.';
  const empty = rows.find((r) => !r.kept && !r.value.trim());
  if (empty) return `Enter a value for ${empty.key.trim()}.`;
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

/** Proposals contain key names only. A new connector can never reuse a stored value. */
export function proposedDraft(server: ConnectorProposal): ConnectorDraft {
  return {
    ...EMPTY_DRAFT,
    name: server.name,
    transport: server.transport,
    url: server.url ?? '',
    command: server.command ? joinCommand(server.command, server.args) : '',
    secrets: (server.keys ?? []).map((key) => ({ key, value: '', kept: false })),
  };
}

/** One line for a test result. */
export function checkSummary(c: ConnectorCheck): string {
  if (!c.ok) return c.message;
  const who = c.server ? `Connected to ${c.server}` : 'Connected';
  if (c.tools === null) return `${who}.`;
  if (!c.tools.length) return `${who}, but it offers no tools yet.`;
  return `${who}: ${c.tools.length} ${c.tools.length === 1 ? 'tool' : 'tools'}.`;
}

/** How the server is reached, worked out from what was entered. */
export function connectorKind(c: Pick<Connector, 'transport'>): string {
  return c.transport === 'stdio' ? 'Runs on this computer' : 'Remote server';
}

/** `connectors.save` params: an empty field of a stored value is sent as `null` (keep it). */
export function toSaveParams(
  d: ConnectorDraft,
  reviewed?: Pick<Connector, 'name' | 'revision'>,
): MethodParams<'connectors.save'> {
  const values: Record<string, string | null> = {};
  for (const r of d.secrets) {
    const key = r.key.trim();
    if (!key) continue;
    const value = r.value.trim();
    values[key] =
      r.kept && !value
        ? null
        : r.prefix && !value.toLowerCase().startsWith(r.prefix.toLowerCase()) && !/^Bearer /i.test(value)
          ? r.prefix + value
          : value;
  }
  const [command = '', ...args] = splitCommand(d.command);
  return {
    ...(reviewed ? { replaces: reviewed.name, revision: reviewed.revision } : {}),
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
    return {
      ...EMPTY_DRAFT,
      name: safeName(host),
      transport: /\/sse\/?(?:\?|$)/.test(t) ? 'sse' : 'http',
      url: t,
    };
  }
  if (/^(?:#[^\n]*\n\s*)*\[\s*mcp_servers\s*\./.test(t)) {
    const first = [...readMcpToml(t)].find(([, s]) => s.command || s.url);
    if (!first) return null;
    const [name, server] = first;
    const local = !!server.command;
    if (local && server.args === null) return null;
    const values = local ? server.env : server.http_headers;
    const keys = local
      ? (server.env_vars ?? [])
      : [
          ...Object.keys(server.env_http_headers ?? {}),
          ...(server.bearer_token_env_var ? ['Authorization'] : []),
        ];
    return {
      ...EMPTY_DRAFT,
      name: safeName(name),
      enabled: server.enabled !== false,
      transport: local ? 'stdio' : 'http',
      command: server.command ? joinCommand(server.command, server.args ?? []) : '',
      url: server.url ?? '',
      secrets: [
        ...rows(values),
        ...[...new Set(keys)]
          .filter((key) => !Object.hasOwn(values ?? {}, key))
          .map((key) => ({ key, value: '', kept: false })),
      ],
    };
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
    const address = parseSnippet(url);
    return {
      ...EMPTY_DRAFT,
      name: safeName(name) || (address?.name ?? ''),
      transport: s.type === 'sse' || (!s.type && address?.transport === 'sse') ? 'sse' : 'http',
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

/** The one field of the form: an address, a command, or a config whose name and keys go to their own fields. */
export function readSetup(text: string, d: ConnectorDraft, saved: ConnectorDraft, named: boolean) {
  const read = parseSnippet(text);
  if (!read) return { text, draft: { ...d, url: '', command: '' } };
  const { url, command, secrets } = read;
  const local = read.transport === 'stdio';
  // The saved address keeps the transport it was saved with.
  const transport = !local && url === saved.url ? saved.transport : read.transport;
  const sameKind = local === (d.transport === 'stdio');
  const config = /^\s*(?:#|["{[])/.test(text);
  return {
    text: config ? url || command : text,
    draft: {
      ...d,
      transport,
      url,
      command,
      name: named ? d.name : read.name,
      secrets: secrets.length ? secrets : sameKind ? d.secrets : [],
    },
  };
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
    ? 'That is a setup line for a terminal, not a server. Run it once in the terminal (the >_ button in the top bar). Agents can use a command-line tool right away, without an integration.'
    : null;
}

/** What a row shows under the name: the command or the host, never a value. */
export function connectorDetail(c: Pick<Connector, 'transport' | 'url' | 'command' | 'args'>): string {
  if (c.transport === 'stdio') return joinCommand(c.command ?? '', c.args);
  try {
    return new URL(c.url ?? '').host;
  } catch {
    return c.url ?? '';
  }
}
