import type { RecentRepo, RepoInfo } from '@aieditor/shared';
import { describe, expect, it, vi } from 'vitest';
import { FakeApi, flush } from '../../test/support/fakeApi.ts';
import { watchRepositories } from './repositories.ts';

const recent = (id: string): RecentRepo => ({ id, name: id, path: `/${id}`, lastOpenedAt: '' });
const info = (id: string): RepoInfo => ({
  ...recent(id),
  kind: 'repo',
  mainPath: `/${id}`,
  isWorktree: false,
  head: { branch: null, oid: null, upstream: null, ahead: 0, behind: 0 },
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function connected() {
  const api = new FakeApi().answer('repo.get', ({ repoId }) => info(repoId));
  api.setState('open');
  return api;
}

describe('workspace list and restoration', () => {
  it('restores once from the switcher snapshot, skipping hidden workspaces', async () => {
    const known = [{ ...recent('last'), hidden: true }, recent('visible')];
    const api = connected().answer('repo.recent', () => known);
    const publish = vi.fn();
    const restore = vi.fn();
    const stop = watchRepositories(api, publish, 'last', restore);
    await flush();
    expect(api.callsOf('repo.recent')).toBe(1);
    expect(publish).toHaveBeenCalledWith(known);
    expect(restore).toHaveBeenCalledWith(info('visible'));
    api.emit('repo.updated', info('new'));
    await flush();
    expect(publish).toHaveBeenCalledTimes(2);
    expect(restore).toHaveBeenCalledTimes(1);
    stop();
    expect(api.listeners('repo.updated')).toBe(0);
    expect(api.listeners('repo.forgotten')).toBe(0);
  });

  it('drops an older snapshot that arrives after a refresh', async () => {
    const first = deferred<RecentRepo[]>();
    const api = connected().answer('repo.recent', () => first.promise);
    const publish = vi.fn();
    const restore = vi.fn();
    const stop = watchRepositories(api, publish, 'old', restore);
    api.answer('repo.recent', () => [recent('new')]);
    api.emit('repo.forgotten', { repoId: 'old' });
    await flush();
    first.resolve([recent('old')]);
    await flush();
    expect(publish).toHaveBeenCalledExactlyOnceWith([recent('new')]);
    expect(restore).toHaveBeenCalledExactlyOnceWith(info('new'));
    stop();
  });

  it('ignores a pending checkout from a closed connection', async () => {
    const get = deferred<RepoInfo>();
    const api = connected()
      .answer('repo.recent', () => [recent('old')])
      .answer('repo.get', () => get.promise);
    const restore = vi.fn();
    const stop = watchRepositories(api, vi.fn(), null, restore);
    await flush();
    expect(api.callsOf('repo.get')).toBe(1);
    stop();
    get.resolve(info('old'));
    await flush();
    expect(restore).not.toHaveBeenCalled();
  });

  it('finishes startup even when the checkout has disappeared', async () => {
    const api = connected()
      .answer('repo.recent', () => [recent('old')])
      .answer('repo.get', () => {
        throw new Error('gone');
      });
    const restore = vi.fn();
    const stop = watchRepositories(api, vi.fn(), null, restore);
    await flush();
    expect(restore).toHaveBeenCalledExactlyOnceWith(null);
    stop();
  });
});
