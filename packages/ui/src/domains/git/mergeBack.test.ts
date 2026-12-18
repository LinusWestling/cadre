import type { WorktreeInfo } from '@aieditor/shared';
import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../../api/client.ts';
import { mergeBack } from './mergeBack.ts';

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
  branch: 'task',
  head: 'a',
  base: 'main',
  checks: { state: 'passed' },
};
const into = { branch: { branch: 'main' } };

describe('confirmed task merge', () => {
  it('refuses a stale confirmation before staging, committing or merging', async () => {
    const call = vi.fn().mockResolvedValueOnce(task).mockResolvedValueOnce(into);
    await expect(mergeBack({ call } as unknown as ApiClient, source, [target], 'old')).rejects.toThrow(
      'changed',
    );
    expect(call.mock.calls.map(([method]) => method)).toEqual(['git.task', 'git.status']);
  });

  it('leaves staged renames alone and merges the exact commit into the parent checkout', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(task)
      .mockResolvedValueOnce(into)
      .mockResolvedValueOnce({
        branch: { branch: 'task', oid: 'a' },
        clean: false,
        entries: [
          { path: 'new', origPath: 'old', index: 'renamed', worktree: 'unmodified' },
          { path: 'extra', index: 'untracked', worktree: 'untracked' },
        ],
      })
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true, status: { clean: true, branch: { branch: 'task', oid: 'c' } } })
      .mockResolvedValueOnce(into)
      .mockResolvedValueOnce({ ok: true });
    expect(await mergeBack({ call } as unknown as ApiClient, source, [target], 'checked')).toMatchObject({
      targetRepoId: 'main',
      committed: true,
      merge: { ok: true },
    });
    expect(call).toHaveBeenCalledWith('git.stage', { repoId: 'task', paths: ['extra'] });
    expect(call).toHaveBeenLastCalledWith('git.merge', { repoId: 'main', ref: 'c' });
  });
});
