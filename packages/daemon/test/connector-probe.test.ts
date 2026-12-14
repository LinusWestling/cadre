import { writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { ConnectorCheck } from '@aieditor/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { registerConnectors } from '../src/modules/connectors/index.ts';
import { probeConnector } from '../src/modules/connectors/probe.ts';
import type { StoredConnector } from '../src/modules/connectors/store.ts';
import { testContext } from './support/context.ts';
import { tempDir } from './support/tmp.ts';

const KEY = 'sk-SECRET-123';
/** A tiny MCP server over stdio: answers the handshake and lists two tools, if `API_KEY` is set. */
const SERVER = `
process.stdin.setEncoding('utf8');
let buf = '';
process.stdin.on('data', (d) => {
  buf += d;
  for (let nl = buf.indexOf('\\n'); nl >= 0; nl = buf.indexOf('\\n')) {
    const m = JSON.parse(buf.slice(0, nl));
    buf = buf.slice(nl + 1);
    if (m.method === 'initialize')
      console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { serverInfo: { name: 'Files' } } }));
    if (m.method === 'tools/list')
      console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: {
        tools: process.env.API_KEY === '${KEY}' ? [{ name: 'read' }, { name: 'write' }] : [] } }));
  }
});`;

const stdio = (command: string, args: string[], env: Record<string, string> = {}): StoredConnector => ({
  name: 'files',
  enabled: true,
  transport: 'stdio',
  command,
  args,
  env,
  headers: {},
});
const web = (url: string, headers: Record<string, string> = {}, transport: 'http' | 'sse' = 'http') =>
  ({ name: 'web', enabled: true, transport, url, env: {}, headers }) satisfies StoredConnector;

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});
const body = async (req: IncomingMessage) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  return JSON.parse(text) as { id?: number; method: string };
};
/** A streamable-HTTP MCP server that wants `x-api-key` when `key` is given; answers as an event stream. */
async function httpServer(key?: string): Promise<string> {
  const server = createServer(async (req, res) => {
    if (req.url !== '/mcp') {
      res.writeHead(404).end('<html>not here</html>');
      return;
    }
    if (key && req.headers['x-api-key'] !== key) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Your API key is missing or was reset.' } }));
      return;
    }
    const m = await body(req);
    if (m.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    const result =
      m.method === 'initialize' ? { serverInfo: { title: 'Magic' } } : { tools: [{ name: 'search' }] };
    res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 's1' });
    res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result })}\n\n`);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('connector test', () => {
  it('connects to a command server with its variables and lists its tools', async () => {
    const file = path.join(await tempDir(), 'server.mjs');
    await writeFile(file, SERVER);
    const check = await probeConnector(stdio(process.execPath, [file], { API_KEY: KEY }));
    expect(check).toEqual({
      ok: true,
      kind: 'ok',
      message: 'Connected.',
      server: 'Files',
      tools: ['read', 'write'],
    });
  });

  it('says so when the program does not exist', async () => {
    const check = await probeConnector(stdio('no-such-program-21st', ['login']));
    expect(check.ok).toBe(false);
    expect(check.kind).toBe('not_found');
    expect(check.message).toBe('The program “no-such-program-21st” was not found on this computer.');
  });

  it('a command that ends (a sign-in, not a server) is reported with what it said', async () => {
    const check = await probeConnector(
      stdio(process.execPath, ['-e', 'console.error("Logged in as someone")']),
    );
    expect(check.kind).toBe('exited');
    expect(check.message).toContain('instead of running a server');
    expect(check.hint).toBe('It said: Logged in as someone');
  });

  it('a program that never answers is stopped after the time limit', async () => {
    const silent = await probeConnector(stdio(process.execPath, ['-e', 'setInterval(() => {}, 1000)']), {
      timeoutMs: 300,
    });
    expect(silent.kind).toBe('no_answer');
    const chatty = await probeConnector(
      stdio(process.execPath, ['-e', 'console.log("Usage: tool <command>"); setInterval(() => {}, 1000)']),
      { timeoutMs: 300 },
    );
    expect(chatty.kind).toBe('not_mcp');
  });

  it('connects to a web server with its key, and never repeats the key', async () => {
    const base = await httpServer(KEY);
    const good = await probeConnector(web(`${base}/mcp`, { 'x-api-key': KEY }));
    expect(good).toEqual({ ok: true, kind: 'ok', message: 'Connected.', server: 'Magic', tools: ['search'] });

    const wrong = await probeConnector(web(`${base}/mcp`, { 'x-api-key': 'sk-OLD-999' }));
    expect(wrong.kind).toBe('refused');
    expect(wrong.hint).toBe('It said: Your API key is missing or was reset.');
    expect(JSON.stringify(wrong)).not.toContain('sk-OLD-999');

    const none = await probeConnector(web(`${base}/mcp`));
    expect(none.kind).toBe('sign_in');
  });

  it('tells a wrong address and an unreachable one apart', async () => {
    const base = await httpServer();
    const wrong = await probeConnector(web(`${base}/nope`));
    expect(wrong.kind).toBe('not_mcp');
    expect(wrong.message).toContain('(404)');
    expect(wrong.hint).toContain('/mcp');
    const gone = await probeConnector(web('http://127.0.0.1:1/mcp'));
    expect(gone.kind).toBe('unreachable');
    // A modern server tried as an older (SSE) one.
    const sse = await probeConnector(web(`${base}/nope`, {}, 'sse'));
    expect(sse.ok).toBe(false);
  });

  it('tests a form before it is saved, using the stored key for a value left empty', async () => {
    const base = await httpServer(KEY);
    const t = await testContext();
    registerConnectors(t.router, t.ctx);
    const connector = { name: 'magic', enabled: true, transport: 'http', url: `${base}/mcp` };
    const call = async (method: string, params: unknown) => {
      const r = await t.call(method, params);
      if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
      return r.result;
    };
    // Not saved yet: the key comes with the form.
    const fresh = (await call('connectors.test', {
      connector: { ...connector, headers: { 'x-api-key': KEY } },
    })) as ConnectorCheck;
    expect(fresh.tools).toEqual(['search']);
    expect(await call('connectors.list', {})).toEqual([]);

    await call('connectors.save', { connector: { ...connector, headers: { 'x-api-key': KEY } } });
    const kept = (await call('connectors.test', {
      replaces: 'magic',
      connector: { ...connector, headers: { 'x-api-key': null } },
    })) as ConnectorCheck;
    expect(kept.ok).toBe(true);
    expect(((await call('connectors.test', { name: 'magic' })) as ConnectorCheck).ok).toBe(true);
    expect((await t.call('connectors.test', { name: 'nope' })).ok).toBe(false);
    expect((await t.call('connectors.test', {})).ok).toBe(false);
  });
});
