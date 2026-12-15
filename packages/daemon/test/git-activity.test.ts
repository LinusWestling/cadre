import { describe, expect, it } from 'vitest';
import { registerGit } from '../src/modules/git/index.ts';
import { desktop, device, testContext } from './support/context.ts';
import { emptyRepo, type Repo } from './support/git.ts';

async function setup() {
  const repo = await emptyRepo();
  const t = await testContext();
  registerGit(t.router, t.ctx);
  const info = await t.repos.open(repo.dir);
  const call = (params: Record<string, unknown> = { days: 30 }, caller = desktop) =>
    t.call('git.activity', { repoId: info.id, ...params }, caller);
  return { repo, call };
}

const stamp = (date: Date): string => {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

async function commit(repo: Repo, file: string, date: Date) {
  await repo.write(file, `${file}\n`);
  repo.git('add', file);
  repo.git('commit', '-qm', file, `--date=${date.toISOString()}`);
}

describe('git.activity', () => {
  it('returns no days for an unborn repository', async () => {
    const { call } = await setup();
    expect(await call()).toMatchObject({ ok: true, result: { days: [] } });
  });

  it('counts author-local days and excludes author dates outside the requested range', async () => {
    const { repo, call } = await setup();
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const old = new Date(today);
    old.setDate(old.getDate() - 400);
    await commit(repo, 'old.txt', old);
    await commit(repo, 'first.txt', today);
    await commit(repo, 'second.txt', today);

    expect(await call()).toMatchObject({
      ok: true,
      result: { days: [{ date: stamp(today), commits: 2 }] },
    });
  });

  it('refuses a device caller', async () => {
    const { call } = await setup();
    expect(await call({ days: 364 }, device)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });
});
