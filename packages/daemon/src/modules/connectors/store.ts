import { isDeepStrictEqual } from 'node:util';
import {
  CONNECTOR_NAME_RE,
  CONNECTOR_TRANSPORTS,
  type Connector,
  type ConnectorTransport,
  connectorEndpoint,
  HUB_MCP_NAME,
  type ParsedParams,
  type SessionSummary,
  setupCommandProblem,
} from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import type { McpServerLaunch } from '../agents/backend.ts';

/** One connector as stored in `connectors.json`, with the values (API keys) the clients never see. */
export interface StoredConnector {
  /** Identity of a saved manual entry, renewed by add and replace. Older entries may omit it. */
  generation?: string;
  plugin?: Connector['plugin'];
  automation?: boolean;
  name: string;
  enabled: boolean;
  transport: ConnectorTransport;
  command?: string;
  args?: string[];
  url?: string;
  env: Record<string, string>;
  headers: Record<string, string>;
}

export type ConnectorInput = ParsedParams<'connectors.save'>['connector'];

export const MAX_CONNECTORS = 32;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function toPublic(c: StoredConnector): Connector {
  return {
    name: c.name,
    ...(c.plugin ? { plugin: c.plugin } : {}),
    enabled: c.enabled,
    ...(c.automation ? { automation: true } : {}),
    transport: c.transport,
    ...(c.transport === 'stdio' ? { command: c.command, args: c.args ?? [] } : { url: c.url }),
    env: Object.keys(c.env),
    headers: Object.keys(c.headers),
  };
}

/** What a CLI is started with: the enabled connectors, values included. */
export function toLaunch(
  list: StoredConnector[],
  scope?: SessionSummary['connectorScope'],
): McpServerLaunch[] {
  const out: McpServerLaunch[] = [];
  for (const c of list) {
    if (scope && !scope.names.includes(c.name)) continue;
    if (scope?.automation ? c.plugin || !c.automation : !c.enabled) continue;
    // Saved by an older build: a setup line is never run at session start.
    if (c.transport === 'stdio' && c.command && setupCommandProblem([c.command, ...(c.args ?? [])])) continue;
    if (c.transport === 'stdio' && c.command)
      out.push({ name: c.name, transport: 'stdio', command: c.command, args: c.args ?? [], env: c.env });
    else if (c.transport !== 'stdio' && c.url)
      out.push({ name: c.name, transport: c.transport, url: c.url, headers: c.headers });
  }
  if (scope && out.length !== scope.names.length)
    fail('forbidden', 'A selected integration is unavailable. Check Integrations.');
  return out;
}

/** Fill in `null` values from what is stored under the same name; a name with no stored value is an error. */
function values(
  input: Record<string, string | null> | undefined,
  kept: Record<string, string>,
  what: 'variable' | 'header',
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    const key = k.trim();
    if (!(what === 'variable' ? ENV_NAME : HEADER_NAME).test(key))
      fail('bad_request', `“${k}” is not a valid ${what} name`);
    const value = v ?? kept[key];
    if (value === undefined) fail('bad_request', `Enter a value for ${key}`);
    if (/[\r\n\0]/.test(value as string)) fail('bad_request', `The value of ${key} has a line break in it`);
    out[key] = value as string;
  }
  return out;
}

/**
 * The list after adding `input`, or after replacing the connector called `replaces` with it (keeping its
 * place and any value sent as `null`). Throws `bad_request`, `conflict` or `not_found`; nothing changes then.
 */
export function saveInto(
  list: StoredConnector[],
  input: ConnectorInput,
  replaces?: string,
  reviewedEndpoints?: readonly string[],
): StoredConnector[] {
  const at = replaces === undefined ? -1 : list.findIndex((c) => c.name === replaces);
  if (replaces !== undefined && at < 0) fail('not_found', `No connector named ${replaces}`);
  const old = list[at];
  if (old?.plugin) fail('conflict', 'Manage this server through its plugin.');
  if (sameName(input.name, HUB_MCP_NAME)) fail('bad_request', `${HUB_MCP_NAME} is the app’s own server`);
  if (list.some((c, i) => i !== at && sameName(c.name, input.name)))
    fail('conflict', `There is already a connector named ${input.name}`);
  if (reviewedEndpoints) {
    const endpoint = connectorEndpoint(input.url);
    if (
      endpoint &&
      list.some(
        (c, i) => i !== at && connectorEndpoint(c.url) === endpoint && !reviewedEndpoints.includes(c.name),
      )
    )
      fail('conflict', 'This endpoint already exists. Return to Import and review the existing connection.');
  }
  if (at < 0 && list.length >= MAX_CONNECTORS)
    fail('bad_request', `No more than ${MAX_CONNECTORS} connectors`);

  let next: StoredConnector;
  if (input.transport === 'stdio') {
    const command = input.command?.trim();
    if (!command) fail('bad_request', 'Enter the command that starts the server');
    const setup = setupCommandProblem([command as string, ...(input.args ?? [])]);
    if (setup) fail('bad_request', setup);
    next = {
      name: input.name,
      enabled: input.enabled,
      transport: 'stdio',
      command,
      args: input.args ?? [],
      env: values(input.env, old?.env ?? {}, 'variable'),
      headers: {},
    };
  } else {
    const url = input.url?.trim() ?? '';
    let ok = false;
    try {
      ok = ['http:', 'https:'].includes(new URL(url).protocol);
    } catch {
      ok = false;
    }
    if (!ok) fail('bad_request', 'Enter the server’s address, starting with https://');
    next = {
      name: input.name,
      enabled: input.enabled,
      transport: input.transport,
      url,
      env: {},
      // A kept value only goes back to the address it was stored for.
      headers: values(input.headers, old?.url === url ? old.headers : {}, 'header'),
    };
  }
  // A changed endpoint or credential requires a fresh automation grant.
  if (old?.automation) {
    const { generation: _generation, automation: _automation, ...previous } = old;
    if (isDeepStrictEqual(previous, { ...next, enabled: old.enabled })) next.automation = true;
  }
  return at < 0 ? [...list, next] : list.map((c, i) => (i === at ? next : c));
}

const strings = (v: unknown): Record<string, string> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string'))
    : {};

/** Read back `connectors.json`, dropping anything that is not a usable connector. */
export function normalizeStored(raw: unknown): StoredConnector[] {
  const items = (raw as { connectors?: unknown } | null)?.connectors;
  if (!Array.isArray(items)) return [];
  const out: StoredConnector[] = [];
  for (const it of items as Array<Record<string, unknown> | null>) {
    if (!it || typeof it.name !== 'string' || !CONNECTOR_NAME_RE.test(it.name)) continue;
    const name = it.name;
    if (sameName(name, HUB_MCP_NAME) || out.some((c) => sameName(c.name, name))) continue;
    const transport = CONNECTOR_TRANSPORTS.find((t) => t === it.transport);
    if (!transport) continue;
    const base = {
      name,
      ...(it.automation === true ? { automation: true } : {}),
      enabled: it.enabled !== false,
      transport,
      ...(typeof it.generation === 'string' ? { generation: it.generation } : {}),
    };
    if (transport === 'stdio') {
      if (typeof it.command !== 'string' || !it.command) continue;
      const args = Array.isArray(it.args) ? it.args.filter((a): a is string => typeof a === 'string') : [];
      out.push({ ...base, command: it.command, args, env: strings(it.env), headers: {} });
    } else {
      if (typeof it.url !== 'string' || !it.url) continue;
      out.push({ ...base, url: it.url, env: {}, headers: strings(it.headers) });
    }
  }
  return out.slice(0, MAX_CONNECTORS);
}
