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
  repo.git('commit', '-qm', file, `--date=${stamp(date)}T12:00:00`);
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

  it('counts by author date, whatever the committer dates say', async () => {
    const { repo, call } = await setup();
    const today = new Date();
    const old = new Date(today);
    old.setDate(old.getDate() - 400);
    await commit(repo, 'below.txt', today);
    // Authored today, committed long ago (a wrong clock): counted, and it does not hide the one below it.
    process.env.GIT_COMMITTER_DATE = `${stamp(old)}T12:00:00`;
    try {
      await commit(repo, 'top.txt', today);
    } finally {
      delete process.env.GIT_COMMITTER_DATE;
    }
    expect(repo.git('log', '-1', '--format=%cs')).toContain(stamp(old));
    expect(await call()).toMatchObject({ ok: true, result: { days: [{ date: stamp(today), commits: 2 }] } });
  });

  it('refuses a device caller', async () => {
    const { call } = await setup();
    expect(await call({ days: 364 }, device)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });
});
