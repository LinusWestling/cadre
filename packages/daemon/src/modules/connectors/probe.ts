import { type ChildProcess, spawn } from 'node:child_process';
import { APP_SLUG, type ConnectorCheck, setupCommandProblem } from '@aieditor/shared';
import { agentEnv } from '../agents/env.ts';
import type { StoredConnector } from './store.ts';

/** How long a server gets to answer. A first `npx` run downloads the package, so this is generous. */
export const PROBE_TIMEOUT_MS = 45_000;
const PROTOCOL = '2025-06-18';
const INIT = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: APP_SLUG, version: '1' } },
};
const INITIALIZED = { jsonrpc: '2.0', method: 'notifications/initialized' };
const TOOLS = { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} };

type Reply = { id?: unknown; result?: Record<string, unknown>; error?: { message?: unknown } };
const bad = (kind: ConnectorCheck['kind'], message: string, hint?: string): ConnectorCheck => ({
  ok: false,
  kind,
  message,
  ...(hint ? { hint } : {}),
  tools: null,
});
const hasHeaders = (c: StoredConnector) => Object.keys(c.headers).length > 0;
const clip = (s: string, n = 240) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const serverName = (r: Reply | undefined) => {
  const info = r?.result?.serverInfo as { title?: unknown; name?: unknown } | undefined;
  const name = info?.title ?? info?.name;
  return typeof name === 'string' && name ? { server: clip(name, 80) } : {};
};
const toolNames = (r: Reply | undefined): string[] => {
  const tools = r?.result?.tools;
  if (!Array.isArray(tools)) return [];
  return tools
    .map((t) => (t as { name?: unknown } | null)?.name)
    .filter((n): n is string => typeof n === 'string')
    .slice(0, 200)
    .map((n) => clip(n, 80));
};

export interface ProbeOptions {
  timeoutMs?: number;
  /** Called with the started program, so the owner can stop it on shutdown. */
  onChild?: (child: ChildProcess) => void;
}

/**
 * Connect to one MCP server the way an agent would (handshake, then the tool list) and say in plain words
 * what happened. Never throws; never puts a stored value in its answer.
 */
export function probeConnector(c: StoredConnector, o: ProbeOptions = {}): Promise<ConnectorCheck> {
  const timeoutMs = o.timeoutMs ?? PROBE_TIMEOUT_MS;
  if (c.transport === 'stdio') return probeCommand(c, timeoutMs, o.onChild);
  return (c.transport === 'sse' ? probeSse(c, timeoutMs) : probeHttp(c, timeoutMs)).catch((e) =>
    unreachable(c, e),
  );
}

function probeCommand(
  c: StoredConnector,
  timeoutMs: number,
  onChild?: (child: ChildProcess) => void,
): Promise<ConnectorCheck> {
  const command = c.command ?? '';
  const privateResponse = Object.keys(c.env).length > 0;
  const setup = setupCommandProblem([command, ...(c.args ?? [])]);
  if (setup)
    return Promise.resolve(
      bad(
        'not_mcp',
        setup,
        'If it installs a command-line tool, agents can use that tool directly: no connector is needed. Remove this one.',
      ),
    );
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(command, c.args ?? [], {
        env: { ...agentEnv(), ...c.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      resolve(bad('not_found', `“${command}” could not be started.`, clip(String(e))));
      return;
    }
    onChild?.(child);
    let out = '';
    let err = '';
    let spoke = false;
    let init: Reply | undefined;
    let settled = false;
    const finish = (check: ConnectorCheck) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 2000).unref();
      resolve(check);
    };
    const timer = setTimeout(
      () =>
        finish(
          spoke
            ? bad(
                'not_mcp',
                `“${command}” started but did not answer as an MCP server.`,
                'This must be the command that runs the server. A sign-in, install or help command does not count.',
              )
            : bad(
                'no_answer',
                `No answer from “${command}” after ${Math.round(timeoutMs / 1000)} seconds.`,
                'It may be waiting for input or still downloading. Run the command in a terminal to see what it does.',
              ),
        ),
      timeoutMs,
    );
    const send = (msg: unknown) => child.stdin?.write(`${JSON.stringify(msg)}\n`, () => undefined);
    child.on('error', (e: NodeJS.ErrnoException) =>
      finish(
        e.code === 'ENOENT'
          ? bad(
              'not_found',
              `The program “${command}” was not found on this computer.`,
              'Check the spelling, or install it first. Most servers are started with npx or uvx.',
            )
          : bad('not_found', `“${command}” could not be started.`, clip(e.message)),
      ),
    );
    child.stdin?.on('error', () => undefined);
    child.stderr?.on('data', (d: Buffer) => {
      err = (err + d.toString('utf8')).slice(-2000);
    });
    child.stdout?.on('data', (d: Buffer) => {
      out += d.toString('utf8');
      if (out.length > 4_000_000) out = out.slice(-1_000_000);
      for (;;) {
        const nl = out.indexOf('\n');
        if (nl < 0) break;
        const line = out.slice(0, nl).trim();
        out = out.slice(nl + 1);
        if (!line) continue;
        spoke = true;
        let msg: Reply;
        try {
          msg = JSON.parse(line) as Reply;
        } catch {
          continue;
        }
        if (msg.id === 1 && msg.result) {
          init = msg;
          send(INITIALIZED);
          send(TOOLS);
        } else if (msg.id === 1) {
          finish(
            bad(
              'not_mcp',
              'The server refused the connection.',
              privateResponse ? undefined : clip(String(msg.error?.message ?? '')),
            ),
          );
        } else if (msg.id === 2) {
          finish({
            ok: true,
            kind: 'ok',
            message: 'Connected.',
            ...(privateResponse ? { tools: null } : { ...serverName(init), tools: toolNames(msg) }),
          });
        }
      }
    });
    child.on('exit', (code) => {
      const last = !privateResponse && err.trim().split('\n').filter(Boolean).pop();
      finish(
        bad(
          'exited',
          `“${[command, ...(c.args ?? [])].join(' ')}” ended${code ? ` (code ${code})` : ''} instead of running a server.`,
          last
            ? `It said: ${clip(last)}`
            : 'This must be the command that runs the server. A sign-in, install or help command does not count.',
        ),
      );
    });
    send(INIT);
  });
}

const host = (c: StoredConnector) => {
  try {
    return new URL(c.url ?? '').host;
  } catch {
    return c.url ?? '';
  }
};

function unreachable(c: StoredConnector, e: unknown): ConnectorCheck {
  const timedOut = (e as { name?: string } | null)?.name === 'TimeoutError';
  return bad(
    timedOut ? 'no_answer' : 'unreachable',
    timedOut ? `No answer from ${host(c)}.` : `${host(c)} could not be reached.`,
    'Check the address and your internet connection.',
  );
}

/** One JSON-RPC answer from a response that is JSON or a short event stream. */
async function reply(res: Response, id: number): Promise<Reply | undefined> {
  const text = clip(await res.text(), 2_000_000);
  const parse = (s: string): Reply | undefined => {
    try {
      const v = JSON.parse(s) as Reply | Reply[];
      return Array.isArray(v) ? v.find((m) => m.id === id) : v;
    } catch {
      return undefined;
    }
  };
  if (!(res.headers.get('content-type') ?? '').includes('text/event-stream')) return parse(text);
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const msg = parse(line.slice(5).trim());
    if (msg?.id === id) return msg;
  }
  return undefined;
}

/** Read an error body only when the probe sent no configured headers. */
async function said(res: Response): Promise<string> {
  try {
    const text = (await res.text()).trim();
    if (!text || text.startsWith('<')) return '';
    try {
      const j = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown };
      const m = typeof j.error === 'string' ? j.error : (j.error?.message ?? j.message);
      return typeof m === 'string' ? clip(m) : '';
    } catch {
      return clip(text);
    }
  } catch {
    return '';
  }
}

async function turnedAway(c: StoredConnector, res: Response): Promise<ConnectorCheck> {
  // A remote endpoint can reflect an authorization header in any response field.
  const privateResponse = hasHeaders(c);
  if (privateResponse) await res.body?.cancel().catch(() => undefined);
  const text = privateResponse ? '' : await said(res);
  const it = text ? `It said: ${text}` : '';
  if (res.status === 401 || res.status === 403) {
    if (privateResponse)
      return bad(
        'refused',
        `${host(c)} did not accept the key.`,
        it || 'Check that the key is current and complete.',
      );
    return bad(
      'sign_in',
      `${host(c)} asks you to sign in.`,
      it ||
        'If the service gives API keys, add one as a header. Otherwise each agent asks you to sign in the first time it uses the server.',
    );
  }
  return bad(
    'not_mcp',
    `That address did not answer as an MCP server (${res.status}).`,
    it || 'Check the address: it usually ends in /mcp.',
  );
}

async function probeHttp(c: StoredConnector, timeoutMs: number): Promise<ConnectorCheck> {
  const signal = AbortSignal.timeout(timeoutMs);
  const post = (body: unknown, extra: Record<string, string> = {}) =>
    fetch(c.url ?? '', {
      method: 'POST',
      ...(c.plugin || hasHeaders(c) ? { redirect: 'error' } : {}),
      signal,
      headers: {
        ...c.headers,
        ...extra,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(body),
    });
  const first = await post(INIT);
  if (!first.ok) return turnedAway(c, first);
  const init = await reply(first, 1);
  if (!init?.result)
    return bad(
      'not_mcp',
      'That address did not answer as an MCP server.',
      'Check the address: it usually ends in /mcp. An older server may need “older server (SSE)”.',
    );
  const session = first.headers.get('mcp-session-id');
  const extra = { 'mcp-protocol-version': PROTOCOL, ...(session ? { 'mcp-session-id': session } : {}) };
  let tools: string[] = [];
  try {
    await (await post(INITIALIZED, extra)).arrayBuffer();
    const listed = await post(TOOLS, extra);
    if (listed.ok) tools = toolNames(await reply(listed, 2));
    else await listed.arrayBuffer();
  } catch {
    // The handshake worked; a server that will not list its tools still counts as connected.
  }
  if (hasHeaders(c)) return { ok: true, kind: 'ok', message: 'Connected.', tools: null };
  return { ok: true, kind: 'ok', message: 'Connected.', ...serverName(init), tools };
}

/** An older (SSE) server: it is there if it opens an event stream. Its tools are not listed. */
async function probeSse(c: StoredConnector, timeoutMs: number): Promise<ConnectorCheck> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new DOMException('timeout', 'TimeoutError')), timeoutMs);
  try {
    const res = await fetch(c.url ?? '', {
      ...(hasHeaders(c) ? { redirect: 'error' } : {}),
      signal: ctl.signal,
      headers: { ...c.headers, accept: 'text/event-stream' },
    });
    if (!res.ok) return turnedAway(c, res);
    if (!(res.headers.get('content-type') ?? '').includes('text/event-stream'))
      return bad(
        'not_mcp',
        'That address did not answer as an older (SSE) server.',
        'Most servers today are not SSE: turn “older server (SSE)” off and test again.',
      );
    return { ok: true, kind: 'ok', message: 'Connected.', tools: null };
  } finally {
    clearTimeout(timer);
    ctl.abort();
  }
}
