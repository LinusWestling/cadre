import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, realpath, rename, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer, get, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { HTTP } from '@aieditor/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerPreview } from '../src/modules/preview/index.ts';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { noDevices } from '../src/server/auth.ts';
import { createHttpHandler } from '../src/server/http.ts';
import { desktop, device, type TestContext, testContext } from './support/context.ts';
import { tempDir } from './support/tmp.ts';

describe('signed chat files', () => {
  let test: TestContext;
  let workspace: string;
  let outside: string;
  let sessionId: string;
  let base: string;
  let server: Server;
  const devices = new Set([device.deviceId, 'temporary-device']);

  beforeAll(async () => {
    test = await testContext();
    workspace = await realpath(await tempDir('chat-workspace-'));
    outside = await realpath(await tempDir('chat-outside-'));
    const repo = await test.repos.open(workspace, true);
    sessionId = (await test.sessions.create({ repoId: repo.id, provider: 'claude', cwd: workspace })).id;
    test.ctx.auth.devices = { ...noDevices, has: (id) => devices.has(id) };
    const sessions = registerSessions(test.router, test.ctx, { newWorktree: async () => workspace });
    registerPreview(test.router, test.ctx, { chatFile: sessions.chatFile });
    const policy = test.ctx.auth.policy;
    const uiDir = await tempDir('chat-ui-');
    await writeFile(path.join(uiDir, 'index.html'), '<!doctype html>');
    server = createServer(createHttpHandler({ uiDir, policy, routes: test.ctx.httpRoutes }));
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    const { port } = server.address() as AddressInfo;
    policy.allowLoopback(port);
    base = `http://127.0.0.1:${port}`;

    await mkdir(path.join(workspace, 'docs'));
    await writeFile(path.join(workspace, 'docs', 'report.pdf'), 'abcdefghij');
    await writeFile(path.join(workspace, 'docs', 'ungranted.pdf'), 'ungranted');
    await writeFile(path.join(workspace, 'empty.mp4'), '');
    await writeFile(path.join(outside, 'local shot.png'), 'snapshot');
    await writeFile(path.join(outside, 'local shot.png.bak'), 'backup');
    await writeFile(path.join(outside, 'hidden.pdf'), 'unknown');
    await writeFile(path.join(workspace, '.env.local'), 'secret');
    await writeFile(path.join(workspace, 'private.pem'), 'secret');
    await writeFile(path.join(outside, 'id_rsa.backup'), 'secret');
    await mkdir(path.join(workspace, '.ssh'));
    await writeFile(path.join(workspace, '.ssh', 'config'), 'secret');
    await mkdir(path.join(workspace, 'Keychains'));
    await writeFile(path.join(workspace, 'Keychains', 'login.keychain-db'), 'secret');
    await mkdir(path.join(workspace, 'sensitive'));
    await writeFile(path.join(workspace, 'sensitive', '.env'), 'secret');
    if (process.platform !== 'win32') {
      await symlink(path.join(workspace, 'docs', 'report.pdf'), path.join(workspace, 'report alias.pdf'));
      await symlink(path.join(outside, 'hidden.pdf'), path.join(workspace, 'escaped.pdf'));
      await symlink(path.join(workspace, 'sensitive', '.env'), path.join(workspace, 'secret alias.txt'));
    }
  });

  afterAll(async () => {
    server?.close();
    for (const stop of test.ctx.onStop) await stop();
  });

  const mint = (file: string, session = sessionId, caller = device) =>
    test.call('session.fileUrl', { sessionId: session, path: file }, caller);
  const grant = async (file: string, caller = device): Promise<string> => {
    const result = await mint(file, sessionId, caller);
    expect(result).toMatchObject({ ok: true, result: { url: expect.stringContaining(HTTP.sessionFiles) } });
    return base + (result as { result: { url: string } }).result.url;
  };
  const mention = (text: string, kind: 'agent' | 'user' = 'agent', session = sessionId) => {
    const item = { id: randomUUID(), at: new Date().toISOString(), text };
    test.sessions
      .items(session)
      .push(kind === 'agent' ? { ...item, kind } : { ...item, kind, source: 'device' });
  };

  it('resolves a desktop link from a parent or child without widening device access', async () => {
    const target = 'App/Packages/SampleUI/Sources/FeatureHome/HomeView.swift';
    const project = path.join(workspace, 'project');
    const file = path.join(project, target);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, 'import SwiftUI');
    const deep = path.join(project, 'App', 'Packages', 'SampleUI');
    const repo = await test.repos.open(deep, true);
    const child = (await test.sessions.create({ repoId: repo.id, provider: 'claude', cwd: deep })).id;
    for (const id of [sessionId, child]) {
      mention(`[Today](${target})`, 'agent', id);
      expect(await mint(target, id, desktop)).toMatchObject({
        result: { desktopPath: file, desktopPreview: { kind: 'text', size: 14 } },
      });
      expect(await mint(target, id)).toMatchObject({ ok: false });
    }
  });

  it('uses exact desktop references for files outside a workspace, including preview links', async () => {
    const file = path.join(outside, 'Outside.swift');
    await writeFile(file, 'import SwiftUI');
    const relative = path.relative(workspace, file).split(path.sep).join('/');
    expect(await mint(relative, sessionId, desktop)).toMatchObject({ ok: false });
    mention(`[Source](preview:${relative})`);
    expect(await mint(relative, sessionId, desktop)).toMatchObject({ result: { desktopPath: file } });
    expect(await mint(relative)).toMatchObject({ ok: false });
    expect(await mint(file)).toMatchObject({ ok: false });
    expect(await mint(path.join(outside, 'hidden.pdf'), sessionId, desktop)).toMatchObject({ ok: false });
  });

  it.each([
    ['preview:', 'wire frame.html'],
    ['preview://', 'wire frame 2.html'],
  ])('opens an agent %s link on the phone', async (scheme, name) => {
    const file = path.join(workspace, name);
    await writeFile(file, '<h1>Tide</h1>');
    expect(await mint(file)).toMatchObject({ ok: false });
    mention(`[Page](${scheme}${encodeURI(file)})`, 'user');
    expect(await mint(file)).toMatchObject({ ok: false });
    mention(`[Page](${scheme}${encodeURI(file)})`);
    expect(await mint(file)).toMatchObject({
      result: { url: expect.stringContaining(`/api/session-files/${encodeURIComponent(name)}?s=`) },
    });
  });

  it('opens a chat page with its folder inside a checkout, and alone outside one', async () => {
    const site = path.join(outside, 'site');
    await mkdir(site);
    await writeFile(path.join(site, 'index.html'), '<script src="app.js"></script>');
    await writeFile(path.join(site, 'app.js'), 'run()');
    const file = path.join(site, 'index.html');
    mention(`[Page](preview:${file})`);
    const script = async () => {
      const grant = await mint(file, sessionId, desktop);
      const { url } = (grant as { result: { url: string } }).result;
      const opened = await test.call('preview.page', { chatUrl: url });
      const frame = await (await fetch((opened as { result: { url: string } }).result.url)).text();
      const src = /src="([^"]+)"/.exec(frame)?.[1] ?? '';
      expect(await (await fetch(src)).text()).toContain('<script src="app.js">');
      return (await fetch(new URL('app.js', src))).status;
    };
    expect(await script()).toBe(404);
    execFileSync('git', ['init', '-q'], { cwd: outside });
    expect(await script()).toBe(200);
    for (const chatUrl of ['/api/session-files/index.html?s=forged', 'https://example.invalid/x'])
      expect(await test.call('preview.page', { chatUrl })).toMatchObject({ ok: false });
  });

  it('declines ambiguous relative paths and prioritizes a direct match', async () => {
    for (const sub of ['first', 'second']) {
      await mkdir(path.join(workspace, sub));
      await writeFile(path.join(workspace, sub, 'Duplicate.swift'), sub);
    }
    expect(await mint('Duplicate.swift', sessionId, desktop)).toMatchObject({ ok: false });
    const direct = path.join(workspace, 'Duplicate.swift');
    await writeFile(direct, 'right file');
    expect(await mint('Duplicate.swift', sessionId, desktop)).toMatchObject({
      result: { desktopPath: direct },
    });
  });

  it('opens only a referenced workspace file and supports browser byte ranges', async () => {
    expect(await mint('./docs/report.pdf')).toMatchObject({ ok: false });
    expect(await mint('./docs/report.pdf', sessionId, desktop)).toMatchObject({
      ok: true,
      result: { desktopPath: path.join(workspace, 'docs', 'report.pdf') },
    });
    mention('[report](./docs/report.pdf)');
    const url = await grant('./docs/report.pdf');
    const full = await fetch(url);
    expect(full.status).toBe(200);
    expect(full.headers.get('content-type')).toBe('application/pdf');
    expect(full.headers.get('content-disposition')).toBe("inline; filename*=UTF-8''report.pdf");
    expect(full.headers.get('cache-control')).toBe('private, no-store');
    expect(await full.text()).toBe('abcdefghij');
    const partial = await fetch(url, { headers: { Range: 'bytes=2-5' } });
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe('bytes 2-5/10');
    expect(await partial.text()).toBe('cdef');
    const tail = await fetch(url, { headers: { Range: 'bytes=-2' } });
    expect(tail.status).toBe(206);
    expect(await tail.text()).toBe('ij');
    const invalid = await fetch(url, { headers: { Range: 'bytes=10-' } });
    expect(invalid.status).toBe(416);
    expect(invalid.headers.get('content-range')).toBe('bytes */10');
    mention('[empty](empty.mp4)');
    expect((await fetch(await grant('empty.mp4'), { headers: { Range: 'bytes=0-' } })).status).toBe(416);
    expect((await fetch(url, { method: 'HEAD' })).headers.get('content-length')).toBe('10');
    expect(await mint('docs/report.pdf')).not.toMatchObject({ result: { desktopPath: expect.anything() } });
  });

  it('keeps file URL HTML grants plain and revocable, including outside a workspace', async () => {
    const file = path.join(outside, 'Profiles.html');
    const page = '<button onclick="this.remove()">Demo</button>';
    await writeFile(file, page);
    expect(await mint(file)).toMatchObject({ ok: false });
    mention(`[Profiles](${pathToFileURL(file).href})`);
    devices.add('html-device');
    const url = await grant(file, { ...device, deviceId: 'html-device' });
    const response = await fetch(url);
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await response.text()).toBe(page);
    devices.delete('html-device');
    expect((await fetch(url)).status).toBe(403);
  });

  it('keeps app scripts restricted and serves no app page to a paired HTTPS host', async () => {
    const host = 'phone.example';
    test.ctx.auth.policy.allowOrigin(`https://${host}`);
    const local = await fetch(base);
    expect(local.headers.get('content-security-policy')?.split('; ')).toContain("script-src 'self'");
    const status = await new Promise<number | undefined>((resolve, reject) => {
      get(base, { headers: { host } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject);
    });
    expect(status).toBe(404);
  });

  it('accepts explicit relative file mentions only from the agent', async () => {
    const pdf = './docs/Storefronts.pdf';
    await writeFile(path.join(workspace, pdf), 'demo');
    mention(pdf, 'user');
    mention('See `./docs/Storefronts.pdf.bak`');
    expect(await mint(pdf)).toMatchObject({ ok: false });
    mention(`Ready: ${pdf}.`);
    const response = await fetch(await grant(pdf));
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(await response.text()).toBe('demo');
  });

  it('requires an exact path in this session’s agent transcript for an outside file', async () => {
    const shot = path.join(outside, 'local shot.png');
    expect(await mint(shot)).toMatchObject({ ok: false });
    mention(`[shot](<${shot}>)`, 'user');
    expect(await mint(shot)).toMatchObject({ ok: false });
    mention(`[backup](<${shot}.bak>)`);
    expect(await mint(shot)).toMatchObject({ ok: false });
    mention(`Here is the screenshot \`${shot}\`.`);
    const response = await fetch(await grant(shot));
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(await response.text()).toBe('snapshot');

    const repo = await test.repos.open(workspace, true);
    const another = await test.sessions.create({ repoId: repo.id, provider: 'claude', cwd: workspace });
    expect(await mint(shot, another.id)).toMatchObject({ ok: false });
  });

  it('does not authorize files referenced only by a user prompt or tool output', async () => {
    const file = path.join(workspace, 'docs', 'ungranted.pdf');
    mention(`[ungranted](<${file}>)`, 'user');
    expect(await mint(file)).toMatchObject({ ok: false });
    const at = new Date().toISOString();
    test.sessions.items(sessionId).push({
      kind: 'tool',
      id: randomUUID(),
      at,
      toolCall: {
        id: randomUUID(),
        sessionId,
        kind: 'read',
        title: 'Read file',
        status: 'completed',
        output: `[ungranted](<${file}>)`,
        startedAt: at,
      },
    });
    expect(await mint(file)).toMatchObject({ ok: false });
  });

  it('rejects unknown paths, traversal, sensitive names, directories and symlink escapes', async () => {
    expect(await mint(path.join(outside, 'hidden.pdf'))).toMatchObject({ ok: false });
    mention(`[key](<${path.join(outside, 'id_rsa.backup')}>)`);
    for (const file of [
      '../hidden.pdf',
      `${workspace}/docs/../docs/report.pdf`,
      '.env.local',
      'private.pem',
      '.ssh/config',
      'Keychains/login.keychain-db',
      path.join(outside, 'id_rsa.backup'),
      'docs',
      'missing.pdf',
    ]) {
      mention(`[file](<${file}>)`);
      expect(await mint(file), file).toMatchObject({ ok: false });
    }
    if (process.platform !== 'win32') {
      mention(`[escape](<${path.join(workspace, 'escaped.pdf')}>)`);
      expect(await mint('escaped.pdf')).toMatchObject({ ok: false });
      mention('[secret](secret%20alias.txt)');
      expect(await mint('secret alias.txt')).toMatchObject({ ok: false });
      mention('[alias](report%20alias.pdf)');
      expect((await fetch(await grant('report alias.pdf'))).status).toBe(200);
    }
  });

  it('returns the same file over an RPC, in pieces, only to the phone that asked for the link', async () => {
    const big = path.join(workspace, 'docs', 'big.bin');
    const bytes = Buffer.from(Uint8Array.from({ length: 9_000_000 }, (_, i) => i % 251));
    await writeFile(big, bytes);
    mention('[big](docs/big.bin) and [report](docs/report.pdf)');
    const read = (url: string, offset?: number, caller = device) =>
      test.call('session.fileData', { url, ...(offset === undefined ? {} : { offset }) }, caller);
    const link = async (file: string) => {
      const out = await test.call('session.fileUrl', { sessionId, path: file }, device);
      if (!out.ok) throw new Error(out.error.message);
      return (out.result as { url: string }).url;
    };
    const url = await link('docs/big.bin');
    const parts: Buffer[] = [];
    for (let at = 0, size = 1; at < size; ) {
      const out = await read(url, at);
      if (!out.ok) throw new Error(out.error.message);
      const piece = out.result as { data: string; size: number; offset: number; name: string };
      expect(piece).toMatchObject({ offset: at, size: bytes.length, name: 'big.bin' });
      const data = Buffer.from(piece.data, 'base64');
      expect(piece.data.length).toBeLessThan(8_000_000);
      parts.push(data);
      at += data.length;
      size = piece.size;
    }
    expect(parts.length).toBeGreaterThan(1);
    expect(Buffer.concat(parts).equals(bytes)).toBe(true);
    expect(await read(url, bytes.length)).toMatchObject({ ok: true, result: { data: '' } });

    const report = await link('docs/report.pdf');
    expect(await read(report)).toMatchObject({
      ok: true,
      result: { mimeType: 'application/pdf', data: Buffer.from('abcdefghij').toString('base64') },
    });
    const refused = { ok: false, error: { code: 'not_found' } };
    expect(await read(report, 0, { ...device, deviceId: 'temporary-device' })).toMatchObject(refused);
    expect(await read(report, 0, { ...device, deviceId: 'unknown' })).toMatchObject(refused);
    for (const bad of [
      report.replace('report', 'other'),
      `${report}x`,
      `http://example.com${report}`,
      `//example.com${report}`,
      '/api/other',
      '/etc/passwd',
      'http://',
    ])
      expect(await read(bad), bad).toMatchObject(refused);
    await writeFile(path.join(workspace, 'docs', 'next.pdf'), 'replacement');
    await rename(path.join(workspace, 'docs', 'next.pdf'), big);
    expect(await read(url)).toMatchObject(refused);
  });

  it('rejects unsigned, tampered, expired and revoked links and mints a fresh URL on a later tap', async () => {
    mention('[report](docs/report.pdf)');
    const url = await grant('docs/report.pdf', { ...device, deviceId: 'temporary-device' });
    expect((await fetch(url.split('?')[0] as string)).status).toBe(403);
    expect((await fetch(`${url}tampered`)).status).toBe(403);
    expect((await fetch(url.replace('report.pdf', 'hidden.pdf'))).status).toBe(404);
    const time = Date.now;
    try {
      Date.now = () => time() + 11 * 60_000;
      expect((await fetch(url)).status).toBe(403);
      const refreshed = await grant('docs/report.pdf', { ...device, deviceId: 'temporary-device' });
      expect(refreshed).not.toBe(url);
      expect((await fetch(refreshed)).status).toBe(200);
    } finally {
      Date.now = time;
    }
    devices.delete('temporary-device');
    expect((await fetch(url)).status).toBe(403);
    expect(
      await mint('docs/report.pdf', sessionId, { ...device, deviceId: 'temporary-device' }),
    ).toMatchObject({ ok: false });
  });

  it('keeps daemon data private even when the file is mentioned', async () => {
    const data = await realpath(test.dataDir);
    const file = path.join(data, '..private.json');
    await writeFile(file, 'daemon data');
    mention(`[data](<${file}>)`);
    expect(await mint(file)).toMatchObject({ ok: false });
    if (process.platform === 'darwin') {
      const alias = path.join(data.toUpperCase(), '..private.json');
      if (await stat(alias).catch(() => null)) {
        mention(`[alias](<${alias}>)`);
        expect(await mint(alias)).toMatchObject({ ok: false });
      }
    }
  });

  it('serves the originally authorized file identity and rejects a replacement', async () => {
    const file = path.join(workspace, 'switch.png');
    await writeFile(file, 'original');
    mention(`[switch](<${file}>)`);
    const url = await grant(file);
    await rename(file, path.join(workspace, 'original.png'));
    await writeFile(file, 'replacement');
    expect((await fetch(url)).status).toBe(404);
  });
});
