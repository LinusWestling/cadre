import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { APP_NAME, HOOK_TOKEN_ENV, HUB_MCP_NAME } from '@aieditor/shared';
import { claudeStatusLineSetting } from '../../usage/index.ts';
import type { HubLaunch, McpServerLaunch } from '../backend.ts';

/**
 * Per-session wiring for the real `claude`, passed as `--settings <file>` and `--mcp-config <file>`.
 * Both apply to this session only and write nothing: the user's own settings and hooks still run
 * (lists merge), and their CLI config files are never edited (D34, research §4).
 */

/** Env var carrying the per-session hook token into claude (and from there into the relay). */
export { HOOK_TOKEN_ENV };
/** Header the hook endpoint checks. */
export const HOOK_TOKEN_HEADER = `x-${APP_NAME.toLowerCase().replace(/[^a-z0-9]/g, '-')}-hook-token`;

/** Events sent as `http` hooks. SessionStart only accepts command hooks, so it goes through the relay. */
export const HTTP_HOOK_EVENTS = [
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'PostToolUseFailure',
  'Notification',
  'SubagentStart',
  'SubagentStop',
  'Stop',
  'StopFailure',
  'PreCompact',
  'PostCompact',
  'Elicitation',
  'ElicitationResult',
  'SessionEnd',
] as const;

const TOOL_EVENTS = new Set(['PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure']);

/** Read-only hub tools run without a prompt; spawn approval is enforced by the daemon anyway (§4.4). */
export const HUB_PREALLOWED = ['list_sessions', 'read_session', 'wait', 'list_automations'].map(
  (t) => `mcp__${HUB_MCP_NAME}__${t}`,
);

/** Seconds. A PermissionRequest waits for a human on the desktop or phone. */
const PERMISSION_TIMEOUT_S = 7 * 24 * 3600;
const REWAKE_TIMEOUT_S = 7 * 24 * 3600;

export interface SettingsInput {
  /** `http://127.0.0.1:<port>/hooks/claude/<sessionId>` */
  hookUrl: string;
  /** Command line that runs the relay script: `[node, relay.mjs]` (+ env prefix for Electron). */
  relay: { command: string; args: string[]; envPrefix: string };
  hub: boolean;
  /** W7's `statusLine` (usage strip). Ours replaces the user's for this session; the shim runs theirs. */
  statusLine?: { type: 'command'; command: string; padding: number };
}

export function buildSettings(o: SettingsInput): Record<string, unknown> {
  const http = (timeout?: number) => ({
    type: 'http',
    url: o.hookUrl,
    headers: { [HOOK_TOKEN_HEADER]: `$${HOOK_TOKEN_ENV}` },
    allowedEnvVars: [HOOK_TOKEN_ENV],
    ...(timeout ? { timeout } : {}),
  });
  const relayCmd = (mode: 'post' | 'rewake', url: string) =>
    `${o.relay.envPrefix}${[o.relay.command, ...o.relay.args, mode, url].map(shellQuote).join(' ')}`;
  const rewake = {
    type: 'command',
    command: relayCmd('rewake', `${o.hookUrl}/rewake`),
    async: true,
    asyncRewake: true,
    timeout: REWAKE_TIMEOUT_S,
  };
  const hooks: Record<string, unknown[]> = {
    SessionStart: [
      { hooks: [{ type: 'command', command: relayCmd('post', o.hookUrl), timeout: 15 }, rewake] },
    ],
  };
  for (const ev of HTTP_HOOK_EVENTS) {
    const h = [http(ev === 'PermissionRequest' ? PERMISSION_TIMEOUT_S : undefined)];
    if (ev === 'Stop') h.push(rewake as never);
    hooks[ev] = [TOOL_EVENTS.has(ev) ? { matcher: '*', hooks: h } : { hooks: h }];
  }
  // Re-arm the long poll when an idle Claude has lost its SessionStart or Stop waiter.
  hooks.Notification?.push({ matcher: 'idle_prompt', hooks: [rewake] });
  return {
    hooks,
    ...(o.statusLine ? { statusLine: o.statusLine } : {}),
    ...(o.hub ? { permissions: { allow: HUB_PREALLOWED } } : {}),
  };
}

/** The `--mcp-config` file: the hub and the user's connectors. Null when there is neither. */
export function buildMcpConfig(
  hub: HubLaunch | null | undefined,
  servers: McpServerLaunch[] = [],
): Record<string, unknown> | null {
  const mcpServers: Record<string, unknown> = {};
  for (const s of servers)
    mcpServers[s.name] =
      s.transport === 'stdio'
        ? { type: 'stdio', command: s.command, args: s.args, env: s.env }
        : { type: s.transport, url: s.url, headers: s.headers };
  // Last, so a connector can never take the hub's name.
  if (hub)
    mcpServers[HUB_MCP_NAME] = {
      type: 'stdio',
      command: hub.command,
      args: hub.args,
      env: hub.env,
      alwaysLoad: true,
    };
  return Object.keys(mcpServers).length ? { mcpServers } : null;
}

/** POSIX single-quote quoting. Claude runs command hooks through a POSIX shell (Git Bash on Windows, unverified). */
export function shellQuote(s: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/** How to run the relay with the runtime the daemon itself runs on (Node, or Electron as Node). */
export function relayRuntime(script: string): SettingsInput['relay'] {
  const electron = Boolean(process.versions.electron);
  return { command: process.execPath, args: [script], envPrefix: electron ? 'ELECTRON_RUN_AS_NODE=1 ' : '' };
}

/** W7's status-line command, run on the daemon's own runtime like the relay (Electron as Node). */
export function statusLineFor(
  relay: SettingsInput['relay'],
  o: { sessionId: string; dataDir: string; cwd?: string },
): NonNullable<SettingsInput['statusLine']> {
  const sl = claudeStatusLineSetting({ ...o, node: relay.command });
  return { ...sl, command: `${relay.envPrefix}${sl.command}` };
}

export interface SessionFiles {
  dir: string;
  settings: string;
  mcp: string | null;
  remove(): Promise<void>;
}

export async function writeSessionFiles(
  dir: string,
  settings: Record<string, unknown>,
  mcp: Record<string, unknown> | null,
): Promise<SessionFiles> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const s = path.join(dir, 'settings.json');
  await writeFile(s, JSON.stringify(settings, null, 2), { mode: 0o600 });
  let m: string | null = null;
  if (mcp) {
    m = path.join(dir, 'mcp.json');
    await writeFile(m, JSON.stringify(mcp, null, 2), { mode: 0o600 });
  }
  return { dir, settings: s, mcp: m, remove: () => rm(dir, { recursive: true, force: true }) };
}

/** One native session's settings (hooks, W7 status line) and MCP config (hub and connectors), in `<stateDir>/<sessionId>`. */
export function prepareSessionFiles(o: {
  hookUrl: string;
  relayScript: string;
  stateDir: string;
  sessionId: string;
  cwd: string;
  /** The daemon's data dir; without it no status line. */
  dataDir?: string;
  hub?: HubLaunch | null;
  mcpServers?: McpServerLaunch[];
}): Promise<SessionFiles> {
  const relay = relayRuntime(o.relayScript);
  const settings = buildSettings({
    hookUrl: o.hookUrl,
    relay,
    hub: !!o.hub,
    // W7: Claude's status-line JSON (5h/7d windows, context) → the usage strip. The shim
    // chains the user's own statusLine read-only, so their terminal footer stays theirs (D34).
    ...(o.dataDir
      ? { statusLine: statusLineFor(relay, { sessionId: o.sessionId, dataDir: o.dataDir, cwd: o.cwd }) }
      : {}),
  });
  return writeSessionFiles(path.join(o.stateDir, o.sessionId), settings, buildMcpConfig(o.hub, o.mcpServers));
}

/**
 * The relay run by command hooks. `post`: forwards the hook payload on stdin to the daemon and
 * prints nothing (SessionStart stdout would become model context). `rewake`: long-polls the
 * daemon; when a hub message arrives it prints it to stderr and exits 2, which wakes an idle
 * session with the text labelled as hook output, never as the user (§4.3 rule 7, §4.5).
 * Written to the data dir at runtime so it works from source, the built daemon and a packaged app.
 */
export const RELAY_SOURCE = `// Generated by ${APP_NAME}. Relays Claude Code command hooks to the local daemon.
import { request } from 'node:http';
const [mode, url] = process.argv.slice(2);
const token = process.env[${JSON.stringify(HOOK_TOKEN_ENV)}] || '';
const readStdin = () => new Promise((resolve) => {
  let s = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => (s += d));
  process.stdin.on('end', () => resolve(s));
  process.stdin.on('error', () => resolve(s));
});
const call = (method, body) => new Promise((resolve, reject) => {
  const headers = { ${JSON.stringify(HOOK_TOKEN_HEADER)}: token };
  if (body !== undefined) Object.assign(headers, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  const req = request(url, { method, headers }, (res) => {
    let text = '';
    res.setEncoding('utf8');
    res.on('data', (d) => (text += d));
    res.on('end', () => resolve({ status: res.statusCode, text }));
  });
  req.on('error', reject);
  req.end(body);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function post() {
  const body = await readStdin();
  try { await call('POST', body); } catch {}
  process.exit(0);
}
async function rewake() {
  readStdin();
  let errors = 0;
  for (;;) {
    try {
      const res = await call('GET');
      if (res.status === 200) {
        process.stderr.write(res.text, () => process.exit(2));
        return;
      }
      if (res.status !== 204) process.exit(0);
      errors = 0;
    } catch {
      errors += 1;
      if (errors > 5) process.exit(0);
      await sleep(2000);
    }
  }
}
(mode === 'rewake' ? rewake : post)();
`;
