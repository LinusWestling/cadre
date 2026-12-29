import type { WorktreeInfo } from '@aieditor/shared';
import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../../api/client.ts';
import { checkoutBusy, mergeBack } from './mergeBack.ts';

const source: WorktreeInfo = {
  path: '/task',
  branch: 'task',
  head: 'a',
  baseBranch: 'main',
  repoId: 'task',
  isMain: false,
  locked: false,
};
const target: WorktreeInfo = {
  path: '/repo',
  branch: 'main',
  head: 'b',
  repoId: 'main',
  isMain: true,
  locked: false,
};
const task = {
  revision: 'checked',
  files: 1,
  dirty: true,
  branch: 'task',
  head: 'a',
  base: 'main',
  checks: { state: 'passed' },
};
const into = { branch: { branch: 'main' } };

describe('confirmed task merge', () => {
  it('allows cleanup for saved chats but keeps checkouts with work in progress', () => {
    const chats = [
      { worktreePath: source.path, archived: true, state: 'done' as const },
      { worktreePath: source.path, state: 'idle' as const },
    ];
    expect(checkoutBusy(source.path + '/', chats)).toBe(false);
    expect(checkoutBusy(source.path, [...chats, { worktreePath: source.path, state: 'running' }])).toBe(true);
    expect(checkoutBusy(target.path, chats)).toBe(false);
  });
  it('refuses a stale confirmation before staging, committing or merging', async () => {
    const call = vi.fn().mockResolvedValueOnce(task).mockResolvedValueOnce(into);
    await expect(mergeBack({ call } as unknown as ApiClient, source, [target], 'old')).rejects.toThrow(
      'changed',
    );
    expect(call.mock.calls.map(([method]) => method)).toEqual(['git.task', 'git.status']);
  });

  it('commits only the confirmed revision and merges its verified oid into the expected branch', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(task)
      .mockResolvedValueOnce(into)
      .mockResolvedValueOnce({ ok: true, status: { clean: true, branch: { branch: 'task', oid: 'c' } } })
      .mockResolvedValueOnce({ ok: true });
    expect(await mergeBack({ call } as unknown as ApiClient, source, [target], 'checked')).toMatchObject({
      targetRepoId: 'main',
      committed: true,
      merge: { ok: true },
    });
    expect(call.mock.calls.slice(2)).toEqual([
      ['git.commit', { repoId: 'task', message: 'Work from task', stageAllAtRevision: 'checked' }],
      ['git.merge', { repoId: 'main', ref: 'c', expectedBranch: 'main' }],
    ]);
  });

  it('also guards worktree actions that start without a task confirmation', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(task)
      .mockResolvedValueOnce(into)
      .mockResolvedValueOnce({ ok: true, status: { clean: true, branch: { branch: 'task', oid: 'c' } } })
      .mockResolvedValueOnce({ ok: true });
    await mergeBack({ call } as unknown as ApiClient, source, [target]);
    expect(call).toHaveBeenCalledWith(
      'git.commit',
      expect.objectContaining({ stageAllAtRevision: 'checked' }),
    );
    expect(call).toHaveBeenLastCalledWith('git.merge', { repoId: 'main', ref: 'c', expectedBranch: 'main' });
  });

  it('stops if staging or commit verification finds another edit', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(task)
      .mockResolvedValueOnce(into)
      .mockRejectedValueOnce(new Error('The worktree changed.'));
    await expect(mergeBack({ call } as unknown as ApiClient, source, [target], 'checked')).rejects.toThrow(
      'changed',
    );
    expect(call.mock.calls.map(([method]) => method)).toEqual(['git.task', 'git.status', 'git.commit']);
  });

  it('pins clean tasks to the reviewed head and propagates a destination change', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce({ ...task, dirty: false })
      .mockResolvedValueOnce(into)
      .mockRejectedValueOnce(new Error('The target checkout changed.'));
    await expect(mergeBack({ call } as unknown as ApiClient, source, [target], 'checked')).rejects.toThrow(
      'target checkout changed',
    );
    expect(call).toHaveBeenLastCalledWith('git.merge', { repoId: 'main', ref: 'a', expectedBranch: 'main' });
  });
});
