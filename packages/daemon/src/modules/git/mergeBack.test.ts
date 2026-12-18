import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GitTaskResult } from '@aieditor/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testContext } from '../../../test/support/context.ts';
import { newRepo } from '../../../test/support/git.ts';
import { tempDir } from '../../../test/support/tmp.ts';
import { registerGit } from './index.ts';
import * as runner from './runner.ts';

afterEach(() => vi.restoreAllMocks());

async function fixture() {
  const r = await newRepo();
  const linked = join(await tempDir(), 'task');
  r.git('worktree', 'add', '-q', '-b', 'task', linked);
  const t = await testContext();
  registerGit(t.router, t.ctx);
  const source = await t.repos.open(linked);
  const target = await t.repos.open(r.dir);
  const task = async () => {
    const response = await t.call('git.task', { repoId: source.id, base: 'main' });
    if (!response.ok) throw new Error(response.error.message);
    return response.result as GitTaskResult;
  };
  const commit = (revision: string) =>
    t.call('git.commit', { repoId: source.id, message: 'Reviewed', stageAllAtRevision: revision });
  const merge = (ref: string) => t.call('git.merge', { repoId: target.id, ref, expectedBranch: 'main' });
  const stop = async () => {
    for (const f of t.ctx.onStop) await f();
  };
  return { r, t, source, target, task, commit, merge, stop };
}

describe('merge-back guards', () => {
  it('commits staged renames and untracked files from the reviewed checkout', async ({ onTestFinished }) => {
    const { r, source, task, commit, merge, stop } = await fixture();
    onTestFinished(stop);
    r.git('-C', source.path, 'mv', 'a.txt', 'renamed');
    await writeFile(join(source.path, 'new file'), 'reviewed');
    const before = await task();
    expect(await commit(before.revision)).toMatchObject({
      ok: true,
      result: { ok: true, status: { clean: true, branch: { branch: 'task' } } },
    });
    const oid = r.git('rev-parse', 'task').trim();
    expect(r.git('show', 'task:new file')).toEqual('reviewed');
    expect(r.git('ls-tree', '--name-only', 'task').trim()).toEqual('new file\nrenamed');
    expect(await merge(oid)).toMatchObject({ ok: true, result: { ok: true, status: { clean: true } } });
    expect(r.git('rev-parse', 'main').trim()).toBe(oid);
  });

  it('rejects a same-path edit before staging, leaving the index untouched', async ({ onTestFinished }) => {
    const { r, source, task, commit, stop } = await fixture();
    onTestFinished(stop);
    const file = join(source.path, 'a.txt');
    await writeFile(file, 'reviewed');
    const before = await task();
    await writeFile(file, 'unseen!!');
    expect(await commit(before.revision)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(r.git('rev-parse', 'task').trim()).toBe(before.head);
    expect(r.git('-C', source.path, 'diff', '--cached')).toBe('');
  });

  it('rejects an edit during staging and releases the lock for another attempt', async ({
    onTestFinished,
  }) => {
    const { r, source, task, commit, stop } = await fixture();
    onTestFinished(stop);
    const file = join(source.path, 'a.txt');
    await writeFile(file, 'reviewed');
    const before = await task();
    const git = runner.git;
    const spy = vi.spyOn(runner, 'git').mockImplementation(async (dir, args, opts) => {
      if (args.includes('add')) await writeFile(file, 'not reviewed');
      return git(dir, args, opts);
    });
    expect(await commit(before.revision)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(r.git('rev-parse', 'task').trim()).toBe(before.head);
    expect(r.git('-C', source.path, 'diff', '--cached')).toBe('');
    spy.mockRestore();
    expect(await commit((await task()).revision)).toMatchObject({ ok: true, result: { ok: true } });
  });

  it('refuses to merge a different tree even when a commit hook leaves a clean checkout', async ({
    onTestFinished,
  }) => {
    const { r, source, task, commit, stop } = await fixture();
    onTestFinished(stop);
    await writeFile(join(source.path, 'a.txt'), 'reviewed');
    await writeFile(
      join(r.dir, '.git/hooks/pre-commit'),
      '#!/bin/sh\necho changed > a.txt\ngit add a.txt\n',
      {
        mode: 0o755,
      },
    );
    const before = await task();
    expect(await commit(before.revision)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(r.git('show', 'task:a.txt')).toBe('changed\n');
    expect(r.git('-C', source.path, 'status', '--porcelain')).toBe('');
    expect(r.git('rev-parse', 'main').trim()).toBe(before.head);
  });

  it('checks the destination after queued branch switches, even at the same commit', async ({
    onTestFinished,
  }) => {
    const { r, source, target, t, merge, stop } = await fixture();
    onTestFinished(stop);
    r.git('-C', source.path, 'commit', '--allow-empty', '-qm', 'change');
    const original = r.git('rev-parse', 'main');
    const [create, result] = await Promise.all([
      t.call('git.branch.create', { repoId: target.id, name: 'other' }),
      merge(r.git('rev-parse', 'task').trim()),
    ]);
    expect(create).toMatchObject({ ok: true, result: { ok: true } });
    expect(result).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(r.git('rev-parse', 'other')).toBe(original);
    expect(r.git('rev-parse', 'main')).toBe(original);
  });

  it('holds the target index against an outside switch through the merge', async ({ onTestFinished }) => {
    const { r, source, merge, stop } = await fixture();
    onTestFinished(stop);
    r.git('branch', 'other');
    r.git('-C', source.path, 'commit', '--allow-empty', '-qm', 'change');
    const original = r.git('rev-parse', 'main');
    const run = runner.runGit;
    let attempted = false;
    vi.spyOn(runner, 'runGit').mockImplementation(async (dir, args, opts) => {
      if (args[0] === 'merge') {
        attempted = true;
        const change = await run(dir, ['switch', 'other']);
        expect(change.exitCode).not.toBe(0);
      }
      return run(dir, args, opts);
    });
    const oid = r.git('rev-parse', 'task').trim();
    expect(await merge(oid)).toMatchObject({ ok: true, result: { ok: true } });
    expect(attempted).toBe(true);
    expect(r.git('rev-parse', 'main').trim()).toBe(oid);
    expect(r.git('rev-parse', 'other')).toBe(original);
  });

  it('leaves a competing Git writer’s lock alone', async ({ onTestFinished }) => {
    const { r, merge, stop } = await fixture();
    onTestFinished(stop);
    const lock = join(r.dir, '.git/index.lock');
    await writeFile(lock, 'another writer');
    expect(await merge(r.git('rev-parse', 'task').trim())).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });
    expect(await readFile(lock, 'utf8')).toBe('another writer');
  });

  it('keeps merge conflicts in the target checkout for Code review', async ({ onTestFinished }) => {
    const { r, source, merge, stop } = await fixture();
    onTestFinished(stop);
    await writeFile(join(source.path, 'a.txt'), 'theirs');
    r.git('-C', source.path, 'commit', '-qam', 'theirs');
    await r.write('a.txt', 'ours');
    r.git('commit', '-qam', 'ours');
    expect(await merge(r.git('rev-parse', 'task').trim())).toMatchObject({
      ok: true,
      result: { ok: false, status: { operation: { kind: 'merge' }, counts: { conflicted: 1 } } },
    });
    r.git('merge', '--abort');
    expect(r.git('status', '--porcelain')).toBe('');
  });
});
