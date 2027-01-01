import type { RecentRepo, SessionSummary } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { busyRepoIds, draftRepoId, matchRepos, moveRow, promptArrived } from './draftRepo.ts';

const r = (id: string, kind?: 'repo' | 'folder'): RecentRepo => ({
  id,
  path: `/dev/${id}`,
  name: id,
  lastOpenedAt: '2026-12-01',
  ...(kind ? { kind } : {}),
});
const repos = [r('folderA', 'folder'), r('b'), r('a', 'repo')];

describe('moveRow', () => {
  it('goes from the filter to either end of the list', () => {
    expect(moveRow(-1, 3, 1)).toBe(0);
    expect(moveRow(-1, 3, -1)).toBe(2);
  });
  it('walks the rows and returns to the filter past the ends', () => {
    expect(moveRow(0, 3, 1)).toBe(1);
    expect(moveRow(2, 3, -1)).toBe(1);
    expect(moveRow(2, 3, 1)).toBe(-1);
    expect(moveRow(0, 3, -1)).toBe(-1);
  });
  it('stays in the filter when nothing is listed', () => {
    expect(moveRow(-1, 0, 1)).toBe(-1);
    expect(moveRow(-1, 0, -1)).toBe(-1);
  });
});

describe('matchRepos', () => {
  const find = (q: string) => matchRepos(repos, q, (x) => `label-${x.id}`).map((x) => x.id);
  it('finds every word in the name or the path, in any case', () => {
    expect(find('FOLDER')).toEqual(['folderA']);
    expect(find('dev label-b')).toEqual(['b']);
    expect(find('nothing')).toEqual([]);
  });
  it('puts a match in the name before one in the path only', () => {
    const all = [{ ...r('chart'), path: '/dev/tide/chart' }, r('tide')];
    expect(matchRepos(all, 'tide', (x) => x.name).map((x) => x.id)).toEqual(['tide', 'chart']);
  });
  it('keeps all of them, in order, without a query', () => {
    expect(find('  ')).toEqual(['folderA', 'b', 'a']);
  });
});

describe('draftRepoId', () => {
  it('keeps the user’s pick while that repository is known', () => {
    expect(draftRepoId('a', repos)).toBe('a');
  });
  it('starts empty unless the + of a repository picked one', () => {
    expect(draftRepoId(null, repos)).toBeUndefined();
    expect(draftRepoId('gone', repos)).toBeUndefined();
    expect(draftRepoId(null, [])).toBeUndefined();
  });
  it('with only one repository, starts in it', () => {
    expect(draftRepoId(null, [r('only')])).toBe('only');
    expect(draftRepoId(null, [r('only'), { ...r('removed'), hidden: true }])).toBe('only');
  });
});

describe('busyRepoIds', () => {
  const s = (repoId: string, state: SessionSummary['state'], extra: Partial<SessionSummary> = {}) =>
    ({ id: `${repoId}-${state}`, repoId, state, origin: 'user', ...extra }) as SessionSummary;
  it('holds repositories with a working top-level session', () => {
    const busy = busyRepoIds([
      s('a', 'running'),
      s('b', 'idle'),
      s('c', 'running', { origin: 'subagent' }),
      s('d', 'waiting', { archived: true }),
      s('e', 'starting'),
    ]);
    expect([...busy].sort()).toEqual(['a', 'e']);
  });
});

describe('a first prompt that failed after its session was made', () => {
  it('is sent again only when the kept session has no message of the user yet', () => {
    expect(promptArrived([])).toBe(false);
    expect(promptArrived([{ kind: 'system' }])).toBe(false);
    expect(promptArrived([{ kind: 'user' }])).toBe(true);
  });
});

it('offers every project opened during onboarding in the draft menu without any sessions', async () => {
  const { openProjects } = await import('../../domains/onboarding/projects.ts');
  const { watchRepositories } = await import('../../state/repositories.ts');
  const { listedRepos } = await import('../../state/repoLabel.ts');
  const { FakeApi, flush } = await import('../../../test/support/fakeApi.ts');
  const stores = new Map<string, import('@aieditor/shared').RecentRepo>();
  const api = new FakeApi()
    .answer('repo.recent', () => [...stores.values()])
    .answer('repo.open', ({ path }) => {
      const row = { path, id: path.slice(1), name: path.slice(1), lastOpenedAt: '' };
      const repo = {
        ...row,
        kind: 'repo' as const,
        mainPath: path,
        isWorktree: false,
        head: { branch: 'main', oid: null, upstream: null, ahead: 0, behind: 0 },
      };
      stores.set(row.id, row);
      api.emit('repo.updated', repo);
      return repo;
    })
    .answer('session.list', () => []);
  api.setState('open');
  let known: import('@aieditor/shared').RecentRepo[] = [];
  const stop = watchRepositories(
    api,
    (repos) => {
      known = repos;
    },
    null,
  );
  try {
    await flush();
    const result = await openProjects(['/studio', '/field-notes', '/atlas'], new Map(), known, {
      open: (path) => api.call('repo.open', { path }),
      forget: (repoId) => api.call('repo.forget', { repoId }),
    });
    await flush();
    expect(result.active?.id).toBe('studio');
    expect(matchRepos(listedRepos(known), '', (repo) => repo.name).map(({ id }) => id)).toEqual([
      'atlas',
      'field-notes',
      'studio',
    ]);
    expect(await api.call('session.list', {})).toEqual([]);
  } finally {
    stop();
  }
});
