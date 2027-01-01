import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { registerRepos } from '../src/modules/repos/index.ts';
import { RepoRegistry } from '../src/modules/repos/registry.ts';
import { testContext } from './support/context.ts';
import { tempDir } from './support/tmp.ts';

describe('the list of known projects', () => {
  it('does not push a project out for one that was removed from the list', async () => {
    const dataDir = await tempDir();
    const known = Array.from({ length: 30 }, (_, i) => ({
      id: `p${i}`,
      path: `/p${i}`,
      name: `p${i}`,
      lastOpenedAt: '2026-01-01T00:00:00.000Z',
    }));
    await writeFile(path.join(dataDir, 'repos.json'), JSON.stringify(known));
    const repos = new RepoRegistry(dataDir);
    await repos.load();
    await repos.forget('p3');
    await repos.open(await tempDir(), true);
    expect(repos.recent().map((r) => r.id)).toEqual(expect.arrayContaining(['p3', 'p29']));
    await repos.open(await tempDir(), true);
    const ids = repos.recent().map((r) => r.id);
    expect(ids).toContain('p3');
    expect(ids).not.toContain('p29');
  });

  it('keeps already-known projects and all projects added before onboarding finishes', async () => {
    const dataDir = await tempDir();
    const known = Array.from({ length: 30 }, (_, i) => ({
      id: `p${i}`,
      path: `/p${i}`,
      name: `p${i}`,
      lastOpenedAt: '2026-01-01T00:00:00.000Z',
    }));
    await writeFile(path.join(dataDir, 'repos.json'), JSON.stringify(known));
    const { ctx, router, call } = await testContext({ dataDir });
    registerRepos(router, ctx);
    const paths = [await tempDir(), await tempDir()];
    for (const project of paths) {
      expect(await call('repo.open', { path: project, folder: true })).toMatchObject({
        ok: true,
        result: { kind: 'folder' },
      });
    }
    const reloaded = new RepoRegistry(dataDir);
    await reloaded.load();
    expect(reloaded.recent()).toHaveLength(32);
    expect(reloaded.recent().map((entry) => entry.id)).toEqual(
      expect.arrayContaining(known.map(({ id }) => id)),
    );
  });
});
