import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type GitStatus, PROTOCOL_VERSION, type RepoInfo } from '@aieditor/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveInside } from '../src/core/paths.ts';
import { type RunningDaemon, startDaemon } from '../src/daemon.ts';
import { abortedDownload } from './support/abortedDownload.ts';
import { TEST_TOKEN as TOKEN, testConfig } from './support/context.ts';
import { emptyRepo } from './support/git.ts';
import { tempDir } from './support/tmp.ts';
import { connect } from './support/ws.ts';

describe('daemon over WebSocket', () => {
  let d: RunningDaemon;
  let dataDir: string;
  let repo: Awaited<ReturnType<typeof emptyRepo>>;

  beforeAll(async () => {
    dataDir = await tempDir();
    repo = await emptyRepo();
    await repo.write('README.md', '# hi\n');
    repo.git('add', '.');
    repo.git('commit', '-qm', 'init');
    await repo.write('README.md', '# hi there\n');
    const uiDir = path.join(dataDir, 'ui');
    await mkdir(path.join(uiDir, 'assets'), { recursive: true });
    await writeFile(path.join(uiDir, 'index.html'), '<!doctype html><title>Test shell</title>');
    await writeFile(path.join(uiDir, 'assets', 'index-current.js'), 'export {};');
    d = await startDaemon({ ...testConfig(dataDir), uiDir });
  });
  afterAll(async () => {
    await d.stop();
    await repo.cleanup();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('answers health without auth', async () => {
    const r = await fetch(`${d.url}/api/health`);
    expect(await r.json()).toMatchObject({ ok: true, protocol: PROTOCOL_VERSION });
  });

  it('serves the app shell for routes but never substitutes it for a missing build asset', async () => {
    const route = await fetch(`${d.url}/session/example`);
    expect(await route.text()).toContain('Test shell');
    const asset = await fetch(`${d.url}/assets/index-current.js`);
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe('export {};');
    const oldAsset = await fetch(`${d.url}/assets/index-previous.js`);
    expect(oldAsset.status).toBe(404);
    expect(oldAsset.headers.get('cache-control')).toBe('no-store');
  });

  it.skipIf(process.platform === 'win32')('closes an asset when the client stops loading it', async () => {
    const file = path.join(dataDir, 'ui', 'assets', 'large.js');
    await writeFile(file, Buffer.alloc(32 * 1024 * 1024));
    await abortedDownload(`${d.url}/assets/large.js`, file);
  });

  it('rejects a wrong token', async () => {
    const c = await connect(d.url, { token: 'nope' });
    expect((await c.closed).code).toBe(4401);
  });

  it('rejects a cross-site Origin before the handshake', async () => {
    await expect(
      connect(d.url, { token: TOKEN }, { headers: { origin: 'https://evil.example' } }),
    ).rejects.toThrow('403');
  });

  it('opens a repo and reads git status', async () => {
    const c = await connect(d.url, { token: TOKEN });
    const welcome = await c.next();
    expect(welcome).toMatchObject({ type: 'welcome', role: 'desktop' });

    const opened = await c.call('repo.open', { path: repo.dir });
    expect(opened.ok).toBe(true);
    const info = opened.result as RepoInfo;
    expect(info.head.branch).toBe('main');

    const st = await c.call('git.status', { repoId: info.id });
    expect(st.ok).toBe(true);
    const status = st.result as GitStatus;
    expect(status.entries).toEqual([{ path: 'README.md', index: 'unmodified', worktree: 'modified' }]);

    const recent = await c.call('repo.recent');
    expect((recent.result as unknown[]).length).toBe(1);
    c.ws.close();
  });

  it('validates params and rejects unknown methods', async () => {
    const c = await connect(d.url, { token: TOKEN });
    await c.next();
    expect(await c.call('git.status', { repoId: 5 })).toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
    expect(await c.call('git.status', { repoId: 'unknown' })).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
    expect(await c.call('git.nope')).toMatchObject({ ok: false, error: { code: 'not_found' } });
    // Every module has landed: usage (W7) answers instead of `not_implemented`.
    expect(await c.call('usage.snapshot', {})).toMatchObject({ ok: true });
    expect(await c.call('hub.spawn.list', {})).toMatchObject({ ok: true, result: [] });
    expect(await c.call('repo.open', { path: dataDir })).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
    c.ws.close();
  });
});

describe('resolveInside', () => {
  it('confines paths to the repo', async () => {
    const root = await tempDir();
    await mkdir(path.join(root, 'src'));
    await expect(resolveInside(root, 'src/a.ts')).resolves.toBe(path.join(root, 'src/a.ts'));
    await expect(resolveInside(root, '../x')).rejects.toThrow('escapes');
    await expect(resolveInside(root, '/etc/passwd')).rejects.toThrow('relative');
    await rm(root, { recursive: true, force: true });
  });
});
