import { createServer, type IncomingMessage, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { Signer } from '../src/core/signing.ts';
import { isDebugPort } from '../src/modules/devserver/detect.ts';
import {
  framable,
  type PreviewProxy,
  startPreviewProxy,
  TICKET_PARAM,
} from '../src/modules/devserver/proxy.ts';

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

/** A dev server that refuses framing, as many apps do, and the preview in front of it. */
async function preview(): Promise<{
  proxy: PreviewProxy;
  port: number;
  cookie: string;
  seen: IncomingMessage[];
}> {
  const seen: IncomingMessage[] = [];
  const server: Server = createServer((req, res) => {
    seen.push(req);
    res.writeHead(200, {
      'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'self'; frame-ancestors 'none'; img-src data:",
    });
    res.end('page');
  });
  server.on('upgrade', (req, socket) => {
    seen.push(req);
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  const signer = new Signer();
  const proxy = await startPreviewProxy({ signer, scope: 's', target: () => ({ host: '127.0.0.1', port }) });
  closers.push(
    () => proxy.close(),
    () => new Promise((r) => server.close(r)),
  );
  const { token } = signer.sign({ k: 'preview-ticket', s: 's' }, 10_000);
  const entry = await get(`${proxy.origin}/?${TICKET_PARAM}=${token}`);
  return { proxy, port, cookie: String(entry.headers['set-cookie']).split(';')[0] as string, seen };
}

const get = (url: string, headers: Record<string, string> = {}) =>
  new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(url, { headers }, (res) => {
      res.resume();
      resolve(res);
    });
    req.on('error', reject);
    // A refused upgrade may end either way.
    req.end();
  });

describe('preview proxy', () => {
  it('shows a page that refuses to be framed, and keeps the rest of its policy', async () => {
    const { proxy, cookie } = await preview();
    const page = await get(`${proxy.origin}/`, { cookie });
    expect(page.statusCode).toBe(200);
    expect(page.headers['x-frame-options']).toBeUndefined();
    expect(page.headers['content-security-policy']).toBe("default-src 'self'; img-src data:");
  });

  it("gives the server its own origin for the page's requests, and no other origin's", async () => {
    const { proxy, port, cookie, seen } = await preview();
    await get(`${proxy.origin}/`, { cookie, origin: proxy.origin });
    await get(`${proxy.origin}/`, { cookie, origin: 'https://evil.example' });
    await get(`${proxy.origin}/`, { cookie, origin: 'http://127.0.0.1:1' });
    await get(`${proxy.origin}/ws`, {
      cookie,
      origin: proxy.origin,
      connection: 'Upgrade',
      upgrade: 'websocket',
    });
    const own = `http://127.0.0.1:${port}`;
    expect(seen.map((r) => r.headers.origin)).toEqual([
      own,
      'https://evil.example',
      'http://127.0.0.1:1',
      own,
    ]);
  });
});

describe('framable', () => {
  it('drops only frame-ancestors, also from several policies, and an empty policy entirely', () => {
    expect(framable({ 'content-security-policy': "Frame-Ancestors 'self' https://a.example" })).toEqual({});
    expect(
      framable({ 'content-security-policy': "frame-ancestors 'none', script-src 'self'; frame-ancestors x" }),
    ).toEqual({ 'content-security-policy': "script-src 'self'" });
    expect(framable({ 'content-security-policy': 'frame-src https:', etag: 'x' })).toEqual({
      'content-security-policy': 'frame-src https:',
      etag: 'x',
    });
  });
});

describe('isDebugPort', () => {
  it('knows the debugger ports of browsers and Node, and leaves their page ports alone', () => {
    expect(isDebugPort('/Applications/Chrome --headless=new --remote-debugging-port=9554', 9554)).toBe(true);
    expect(isDebugPort('node --inspect server.js', 9229)).toBe(true);
    expect(isDebugPort('node --inspect server.js', 3000)).toBe(false);
    expect(isDebugPort('node --inspect-brk=127.0.0.1:9300 server.js', 9300)).toBe(true);
    expect(isDebugPort('node --inspect=9300 server.js', 9229)).toBe(false);
    expect(isDebugPort('node vite --port 9229', 9229)).toBe(false);
    expect(isDebugPort('electron . --remote-debugging-port=9222', 3000)).toBe(false);
    expect(isDebugPort('chrome --remote-debugging-address=0.0.0.0', 3000)).toBe(false);
    expect(isDebugPort('node --inspect --inspect-port=9300 server.js', 9300)).toBe(true);
    expect(isDebugPort('node --inspect --inspect-port=9300 server.js', 9229)).toBe(false);
    expect(isDebugPort('node --inspect=[::1]:9300 server.js', 9300)).toBe(true);
  });
});
