import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { chmod, mkdir, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { type DevServerState, envVar, type PreviewItem, REPO_CONFIG_DIR } from '@aieditor/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type RunningDaemon, startDaemon } from '../src/daemon.ts';
import { abortedDownload } from './support/abortedDownload.ts';
import { testConfig } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { emptyRepo } from './support/git.ts';
import { tempDir } from './support/tmp.ts';
import { connect, rpcOnce } from './support/ws.ts';

const TOKEN = 'preview-test-token';
const SERVER_JS = `
const http = require('node:http');
http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({
    env: Object.keys(process.env).filter((k) => k.startsWith('${envVar('')}')),
    cookie: req.headers.cookie ?? null,
    host: req.headers.host,
  }));
}).listen(Number(process.env.PORT), '127.0.0.1');
`;

const rpc = (url: string, method: string, params: unknown) => rpcOnce(url, TOKEN, method, params);

/** fetch that never follows redirects, so cookies and Location can be inspected. */
const raw = (url: string, init: { headers?: Record<string, string> } = {}) =>
  new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    http
      .get(url, { headers: init.headers }, (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      })
      .on('error', reject);
  });

/** Dev servers take a while to start and stop. */
const POLL = { timeoutMs: 15_000, intervalMs: 100 };

describe('preview files + dev server isolation', () => {
  let d: RunningDaemon;
  let dataDir: string;
  let repo: Awaited<ReturnType<typeof emptyRepo>>;
  let repoId: string;
  let outside: string;

  beforeAll(async () => {
    dataDir = await tempDir();
    outside = await tempDir();
    repo = await emptyRepo();
    await repo.write('doc.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    await repo.write('page.html', '<script>alert(1)</script>');
    await repo.write('data.csv', 'a,b\n1,2\n');
    await repo.write('video.mp4', '0123456789');
    await repo.write('server.cjs', SERVER_JS);
    await repo.write('crash.cjs', "console.log('booting'); console.error('boom'); process.exit(3);");
    await writeFile(path.join(outside, 'secret.csv'), 'top,secret\n');
    await symlink(path.join(outside, 'secret.csv'), path.join(repo.dir, 'link.csv'));
    d = await startDaemon(testConfig(dataDir, { desktopToken: TOKEN }));
    repoId = (await d.ctx.repos.open(repo.dir)).id;
  });
  afterAll(async () => {
    await d.stop();
    await repo.cleanup();
    await rm(dataDir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  const urlFor = async (p: string) => {
    const r = await rpc(d.url, 'preview.url', { repoId, path: p });
    return r.ok ? `${d.url}${r.result.url}` : r;
  };

  it('lists previewable files', async () => {
    const r = await rpc(d.url, 'preview.list', { repoId });
    const items = r.result as PreviewItem[];
    expect(items.find((i) => i.path === 'doc.svg')?.kind).toBe('svg');
    expect(items.find((i) => i.path === 'data.csv')?.kind).toBe('csv');
    expect(items.find((i) => i.path === 'server.cjs')).toBeUndefined();
  });

  it('locates a file in a nested repository, absolute or relative', async () => {
    const nested = path.join(repo.dir, 'inner');
    await mkdir(path.join(nested, 'docs'), { recursive: true });
    await writeFile(path.join(nested, 'docs', 'n.png'), 'x');
    execFileSync('git', ['init', '-q'], { cwd: nested });
    const rel = await rpc(d.url, 'preview.locate', { repoId, path: 'docs/n.png' });
    expect(rel.result).toEqual({ abs: path.join(realpathSync(nested), 'docs', 'n.png'), repoId: null });
    const abs = await rpc(d.url, 'preview.locate', { repoId, path: path.join(nested, 'docs', 'n.png') });
    expect((abs.result as { repoId: null }).repoId).toBeNull();
    const own = await rpc(d.url, 'preview.locate', { repoId, path: 'page.html' });
    expect((own.result as { repoId: string }).repoId).toBe(repoId);
    expect((await rpc(d.url, 'preview.locate', { repoId, path: 'nope/x.png' })).result).toBeNull();
  });

  it('serves files with a sandboxing CSP and never executes SVG/HTML inline', async () => {
    const svg = await raw((await urlFor('doc.svg')) as string);
    expect(svg.headers['content-security-policy']).toMatch(/^sandbox;/);
    expect(svg.headers['content-disposition']).toMatch(/^attachment/);
    expect(svg.headers['x-content-type-options']).toBe('nosniff');
    const html = await raw((await urlFor('page.html')) as string);
    expect(html.headers['content-type']).toMatch(/^text\/plain/);
    expect(html.headers['content-disposition']).toMatch(/^attachment/);
    const csv = await raw((await urlFor('data.csv')) as string);
    expect(csv.body).toBe('a,b\n1,2\n');
    expect(csv.headers['content-disposition']).toMatch(/^inline/);
  });

  it('supports byte ranges for media', async () => {
    const r = await raw((await urlFor('video.mp4')) as string, { headers: { range: 'bytes=2-4' } });
    expect(r.status).toBe(206);
    expect(r.body).toBe('234');
    expect(r.headers['content-range']).toBe('bytes 2-4/10');
  });

  // A media player drops a request at every seek, and a phone drops them with the network.
  it.skipIf(process.platform === 'win32')('closes the file when the client stops reading', async () => {
    const file = path.join(repo.dir, 'long.mp4');
    await writeFile(file, Buffer.alloc(32 * 1024 * 1024));
    await abortedDownload((await urlFor('long.mp4')) as string, file);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'ends the request for a file that cannot be read',
    async () => {
      const file = path.join(repo.dir, 'locked.csv');
      await writeFile(file, 'a,b\n');
      const url = (await urlFor('locked.csv')) as string;
      await chmod(file, 0o000);
      try {
        await expect(raw(url)).rejects.toThrow();
      } finally {
        await chmod(file, 0o600);
      }
    },
    3000,
  );

  it('refuses tampered, foreign and escaping requests', async () => {
    const good = (await urlFor('data.csv')) as string;
    expect((await raw(`${good}x`)).status).toBe(403);
    expect((await raw(`${d.url}/api/files/data.csv`)).status).toBe(403);
    expect((await urlFor('../outside.csv')) as unknown).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect((await urlFor('link.csv')) as unknown).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect((await urlFor('/etc/passwd')) as unknown).toMatchObject({ ok: false });
    // A preview ticket/cookie is not a file link (token kinds are not interchangeable).
    expect(
      (await raw(`${d.url}/api/files/x?s=${good.split('s=')[1]?.replace(/^[^.]+/, 'e30')}`)).status,
    ).toBe(403);
  });

  it('never serves git internals, under another spelling or through a link', async () => {
    await symlink('.git', path.join(repo.dir, 'meta'));
    for (const p of ['.git/config', '.GIT/config', 'meta/config']) {
      const link = await urlFor(p);
      if (typeof link === 'string') expect((await raw(link)).body, p).not.toContain('[core]');
    }
    await rm(path.join(repo.dir, 'meta'));
  });

  it('opens an HTML page on an isolated origin that reaches its own folder only', async () => {
    await repo.write('site/index.html', '<script src="app.js"></script><img src="../doc.svg">');
    await repo.write('site/app.js', 'run()');
    await symlink(path.join(outside, 'secret.csv'), path.join(repo.dir, 'site', 'link.csv'));
    const missing: string[][] = [];
    const off = d.ctx.bus.onAny((topic, data) => {
      if (topic === 'preview.missing') missing.push((data as { files: string[] }).files);
    });
    const opened = await rpc(d.url, 'preview.page', { repoId, path: 'site/index.html' });
    const frame = opened.result as { id: string; url: string };
    expect(new URL(frame.url).origin).not.toBe(new URL(d.url).origin);

    const shell = await raw(frame.url);
    expect(shell.body).toContain('sandbox="allow-scripts"');
    expect(shell.body).not.toMatch(/<script|allow-same-origin/);
    const src = /src="([^"]+)"/.exec(shell.body)?.[1] ?? '';
    // The page can go nowhere but to its own address.
    expect(shell.headers['content-security-policy']).toContain(`frame-src ${src};`);

    const page = await raw(src);
    const policy = String(page.headers['content-security-policy']).split('; ');
    const own = src.replace(/site\/index\.html$/, '');
    expect(policy).toEqual(
      expect.arrayContaining([
        'sandbox allow-scripts',
        "default-src 'none'",
        "connect-src 'none'",
        "frame-src 'none'",
        "worker-src 'none'",
        "form-action 'none'",
        `script-src 'unsafe-inline' ${own}`,
      ]),
    );
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');

    const script = await raw(new URL('app.js', src).href);
    expect(script).toMatchObject({ status: 200, body: 'run()' });
    expect(script.headers['content-type']).toMatch(/^text\/javascript/);
    // An image the HTML names may lie elsewhere in the checkout. Nothing else there may be read.
    expect((await raw(`${own}doc.svg`)).status).toBe(200);
    for (const p of ['data.csv', 'site/link.csv', '..%2f..%2fetc%2fpasswd', 'site/gone.js', '.git/config'])
      expect((await raw(own + p)).status, p).toBe(404);
    expect((await raw(src, { headers: { host: 'rebound.example' } })).status).toBe(421);
    expect((await raw(src.replace(frame.id, 'x'.repeat(32)))).status).toBe(404);
    expect(missing.at(-1)).toEqual(
      expect.arrayContaining(['../data.csv', 'link.csv', 'gone.js', '../.git/config']),
    );
    // Too big comes first, so the short message in the UI always names it.
    const big = path.join(repo.dir, 'site', 'big.html');
    await writeFile(big, '');
    await truncate(big, 100 * 1024 * 1024 + 1);
    expect((await raw(`${own}site/big.html`)).status).toBe(413);
    expect(missing.at(-1)?.[0]).toBe('big.html (over 100 MB)');
    // A page that grows past the limit after it was opened is refused too, never read whole.
    await truncate(path.join(repo.dir, 'site', 'index.html'), 100 * 1024 * 1024 + 1);
    expect((await raw(src)).status).toBe(413);
    expect(missing.at(-1)?.[0]).toBe('index.html (over 100 MB)');
    off();
    expect(await rpc(d.url, 'preview.page', { repoId, path: 'site/big.html' })).toMatchObject({
      ok: false,
      error: { message: 'the file is over 100 MB' },
    });
    expect(await rpc(d.url, 'preview.page', { repoId, path: 'data.csv' })).toMatchObject({ ok: false });
    expect(await rpc(d.url, 'preview.page', { repoId, path: '../x.html' })).toMatchObject({ ok: false });
  });

  it('round-trips run configs and rejects bad ones', async () => {
    const configs = [
      { id: 'web', name: 'web', command: 'node server.cjs', port: 0 + 47311 },
      { id: 'crash', name: 'crash', command: 'node crash.cjs', port: 47312 },
    ];
    const saved = await rpc(d.url, 'devserver.saveConfigs', { repoId, configs });
    expect(saved.ok).toBe(true);
    const back = await rpc(d.url, 'devserver.configs', { repoId });
    expect(back.result).toEqual(configs);
    const dup = await rpc(d.url, 'devserver.saveConfigs', { repoId, configs: [configs[0], configs[0]] });
    expect(dup).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    const esc = await rpc(d.url, 'devserver.saveConfigs', {
      repoId,
      configs: [{ ...configs[0], cwd: '../..' }],
    });
    expect(esc).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    await writeFile(path.join(repo.dir, REPO_CONFIG_DIR, 'run.json'), '{nope');
    expect(await rpc(d.url, 'devserver.configs', { repoId })).toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
    await rpc(d.url, 'devserver.saveConfigs', { repoId, configs });
  });

  it('keeps the preview origin separate from the app origin and unusable against /ws', async () => {
    const started = await rpc(d.url, 'devserver.start', { repoId, configId: 'web' });
    expect(started.ok).toBe(true);
    const state = await eventually(async () => {
      const s = (await rpc(d.url, 'devserver.state', { repoId })).result as DevServerState[];
      const web = s.find((x) => x.configId === 'web');
      return web?.status === 'running' ? web : undefined;
    }, POLL);
    // Configured ports are skipped by external detection. A nested project still sees the running server.
    const nested = path.join(repo.dir, 'App', 'Packages', 'UI');
    await mkdir(nested, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: nested });
    const child = await d.ctx.repos.open(nested);
    const nearby = (await rpc(d.url, 'devserver.state', { repoId: child.id })).result as DevServerState[];
    const shared = nearby.find((s) => s.pid === state.pid);
    expect(shared).toMatchObject({
      repoId: child.id,
      detected: { port: 47311, managed: { repoId, configId: 'web' } },
    });
    expect((await raw(shared?.previewUrl as string)).status).toBe(302);
    expect(
      await rpc(d.url, 'devserver.stop', { repoId, configId: 'web', pid: Number(state.pid) + 1 }),
    ).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });
    const preview = new URL(state.previewUrl as string);
    expect(preview.origin).not.toBe(new URL(d.url).origin);
    expect(preview.port).not.toBe(String(d.port));

    // No cookie: refused. Wrong host header (DNS rebinding): refused.
    expect((await raw(`${preview.origin}/`)).status).toBe(403);
    expect((await raw(`${preview.origin}/`, { headers: { host: 'evil.example' } })).status).toBe(421);
    // Ticket → cookie + redirect, ticket removed from the URL.
    const entry = await raw(state.previewUrl as string);
    expect(entry.status).toBe(302);
    expect(entry.headers.location).toBe('/');
    const setCookie = String(entry.headers['set-cookie']);
    expect(setCookie).toMatch(/HttpOnly/);
    const cookie = setCookie.split(';')[0] as string;
    const page = await raw(`${preview.origin}/`, { headers: { cookie: `${cookie}; theirs=1` } });
    const seen = JSON.parse(page.body);
    // Untrusted dev-server code never sees our cookie nor any of our env (desktop token).
    expect(seen.cookie).toBe('theirs=1');
    expect(seen.env).toEqual([]);
    // Tickets minted for another scope do not work; a tampered one neither.
    expect((await raw(`${preview.origin}/?__preview_ticket=bad`)).status).toBe(403);

    // The preview cookie cannot authenticate the app: /ws needs the hello token, and the preview
    // origin is not an allowed WebSocket Origin.
    await expect(connect(d.url, false, { headers: { origin: preview.origin, cookie } })).rejects.toThrow(
      '403',
    );
    const noToken = await connect(d.url, {}, { headers: { cookie } });
    expect((await noToken.closed).code).toBe(4401);
    // And the cookie does not open signed file URLs on the app origin either.
    expect((await raw(`${d.url}/api/files/data.csv`, { headers: { cookie } })).status).toBe(403);

    await rpc(d.url, 'devserver.stop', { repoId, configId: 'web' });
  });

  it.skipIf(process.platform === 'win32')(
    'lists a server an agent started in the repo, previews it through the proxy, and stops it',
    async () => {
      const { spawn } = await import('node:child_process');
      const port = 20000 + Math.floor(Math.random() * 20000);
      // What an agent's `npm run dev` amounts to: a process in the repo listening on a port.
      const kid = spawn(process.execPath, ['server.cjs'], {
        cwd: repo.dir,
        env: { ...process.env, PORT: String(port) },
        stdio: 'ignore',
      });
      try {
        const found = await eventually(async () => {
          const s = (await rpc(d.url, 'devserver.state', { repoId })).result as DevServerState[];
          return s.find((x) => x.configId === `detected:${port}`);
        }, POLL);
        expect(found).toMatchObject({ status: 'running', pid: kid.pid, detected: { port } });
        expect(found.localUrl).toBe(`http://localhost:${port}`);
        // Same isolation as a configured server: its own origin, a ticket, then a cookie.
        const preview = new URL(found.previewUrl as string);
        expect(preview.port).not.toBe(String(port));
        expect((await raw(`${preview.origin}/`)).status).toBe(403);
        const entry = await raw(found.previewUrl as string);
        expect(entry.status).toBe(302);
        const cookie = String(entry.headers['set-cookie']).split(';')[0] as string;
        const page = await raw(`${preview.origin}/`, { headers: { cookie } });
        expect(JSON.parse(page.body).host).toBe(`127.0.0.1:${port}`);
        expect((await rpc(d.url, 'devserver.start', { repoId, configId: `detected:${port}` })).ok).toBe(
          false,
        );

        const exited = new Promise((r) => kid.once('exit', r));
        expect(
          (
            await rpc(d.url, 'devserver.stop', {
              repoId,
              configId: `detected:${port}`,
              pid: found.pid,
              instanceId: found.detected?.instanceId,
            })
          ).ok,
        ).toBe(true);
        await exited;
        await eventually(async () => {
          const s = (await rpc(d.url, 'devserver.state', { repoId })).result as DevServerState[];
          return !s.some((x) => x.configId === `detected:${port}`);
        }, POLL);
      } finally {
        kid.kill();
      }
    },
    30_000,
  );

  it('reports a crashing config with its exit code and logs', async () => {
    await rpc(d.url, 'devserver.start', { repoId, configId: 'crash' });
    const st = await eventually(async () => {
      const s = (await rpc(d.url, 'devserver.state', { repoId })).result as DevServerState[];
      const c = s.find((x) => x.configId === 'crash');
      return c?.status === 'crashed' ? c : undefined;
    }, POLL);
    expect(st.exitCode).toBe(3);
    const logs = (await rpc(d.url, 'devserver.logs', { repoId, configId: 'crash' })).result as string;
    expect(logs).toContain('boom');
  });

  it('stops dev servers when the daemon shuts down', async () => {
    const own = await startDaemon(testConfig(await tempDir(), { desktopToken: TOKEN }));
    const id = (await own.ctx.repos.open(repo.dir)).id;
    await mkdir(path.join(repo.dir, REPO_CONFIG_DIR), { recursive: true });
    const res = await rpc(own.url, 'devserver.start', { repoId: id, configId: 'web' });
    const pid = res.result.pid as number;
    expect(pid).toBeGreaterThan(0);
    await eventually(async () => {
      const s = (await rpc(own.url, 'devserver.state', { repoId: id })).result as DevServerState[];
      return s.find((x) => x.configId === 'web')?.status === 'running';
    }, POLL);
    await own.stop();
    await eventually(
      async () => {
        try {
          process.kill(pid, 0);
          return false;
        } catch {
          return true;
        }
      },
      { ...POLL, timeoutMs: 5000 },
    );
  });
});
