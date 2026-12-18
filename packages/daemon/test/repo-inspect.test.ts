import { expect, it } from 'vitest';
import { registerRepos } from '../src/modules/repos/index.ts';
import { device, testContext } from './support/context.ts';
import { tempDir } from './support/tmp.ts';

it('previews a plain folder without adding it to recent projects, then explicitly opens it', async () => {
  const h = await testContext();
  registerRepos(h.router, h.ctx);
  const path = await tempDir();
  await expect(h.call('repo.inspect', { path }, device)).resolves.toMatchObject({
    ok: false,
    error: { code: 'forbidden' },
  });
  await expect(h.call('repo.inspect', { path })).resolves.toMatchObject({
    ok: true,
    result: { kind: 'folder' },
  });
  expect(h.repos.recent()).toEqual([]);
  await expect(h.call('repo.open', { path, folder: true })).resolves.toMatchObject({
    ok: true,
    result: { kind: 'folder' },
  });
  expect(h.repos.recent()).toHaveLength(1);
});
