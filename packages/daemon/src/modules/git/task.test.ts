import { join } from 'node:path';
import { APP_ENV_PREFIX, type GitTaskResult } from '@aieditor/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { device, testContext } from '../../../test/support/context.ts';
import { eventually } from '../../../test/support/eventually.ts';
import { emptyRepo, newRepo } from '../../../test/support/git.ts';
import { tempDir } from '../../../test/support/tmp.ts';
import { registerGit } from './index.ts';
import { ciStatus } from './pullRequest.ts';
import * as runner from './runner.ts';
import * as proc from './taskProcess.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function fixture(dir: string) {
  const t = await testContext();
  const repo = await t.repos.open(dir);
  const repoId = repo.id;
  registerGit(t.router, t.ctx);
  const stop = async () => {
    for (const f of t.ctx.onStop) await f();
  };
  const task = async (base?: string) => {
    const response = await t.call('git.task', { repoId, base });
    if (!response.ok) throw new Error(response.error.message);
    return response.result as GitTaskResult;
  };
  const checks = async (action: 'once' | 'enable', revision: string) =>
    t.call('git.taskChecks', { repoId, action, revision, trust: true });
  const until = (state: string) =>
    eventually(
      async () => {
        const result = await task();
        return result.checks.state === state && result;
      },
      { what: state },
    );
  return { ...t, repo, repoId, stop, task, checks, until };
}

describe('checkout results', () => {
  it('compares untracked restorations to the base without staging them', async ({ onTestFinished }) => {
    const r = await newRepo({ 'a.txt': 'one\ntwo\n' });
    r.git('switch', '-qc', 'feature');
    r.git('rm', 'a.txt');
    r.git('commit', '-qm', 'delete');
    const t = await fixture(r.dir);
    onTestFinished(t.stop);
    await r.write('a.txt', 'one\ntwo\n');
    expect(await t.task()).toMatchObject({ files: 0, additions: 0, deletions: 0 });
    await r.write('a.txt', 'one\nthree\n');
    expect(await t.task()).toMatchObject({ files: 1, additions: 1, deletions: 1 });
    expect(r.git('status', '--porcelain').trim()).toBe('?? a.txt');
  });

  it('counts the net Git diff, including staged, untracked, binary and partially reverted changes', async ({
    onTestFinished,
  }) => {
    const r = await newRepo();
    const t = await fixture(r.dir);
    onTestFinished(t.stop);
    expect(await t.task()).toMatchObject({ files: 0, base: null, dirty: false });
    await r.write('a.txt', 'one\n2\n3\n');
    r.git('add', 'a.txt');
    await r.write('a.txt', 'one\ntwo\n3\n');
    await r.write('docs/x.txt', 'first\nsecond');
    await r.write('empty.txt', '');
    await r.write('binary', '\0\n');
    const changed = await t.task();
    expect(changed).toMatchObject({ files: 4, additions: 3, deletions: 1, dirty: true });
    await r.write('a.txt', 'one\ntwo\n4\n');
    expect((await t.task()).revision).not.toBe(changed.revision);
    await r.write('a.txt', 'one\ntwo\nthree\n');
    expect(await t.task()).toMatchObject({ files: 3, additions: 2, deletions: 0 });
  });

  it('uses the worktree merge base including commits, also on a main checkout feature branch', async ({
    onTestFinished,
  }) => {
    const r = await newRepo();
    r.git('switch', '-qc', 'feature');
    r.git('mv', 'a.txt', 'renamed file');
    r.git('commit', '-qm', 'rename');
    const main = await fixture(r.dir);
    onTestFinished(main.stop);
    expect(await main.task()).toMatchObject({
      files: 1,
      firstPath: 'renamed file',
      base: 'main',
      prBase: 'main',
    });
    const dir = join(await tempDir(), 'linked');
    r.git('worktree', 'add', '-q', '-b', 'linked', dir);
    const wt = await fixture(dir);
    onTestFinished(wt.stop);
    expect(await wt.task('feature')).toMatchObject({ files: 0, base: 'feature', prBase: 'feature' });
    expect(await wt.task('main')).toMatchObject({ files: 1, base: 'main' });
  });

  it('keeps large untracked files in the tally and marks the line counts as partial', async ({
    onTestFinished,
  }) => {
    const r = await newRepo();
    await r.write('small.txt', 'new');
    await r.write('large.txt', 'x'.repeat(1_000_001));
    const t = await fixture(r.dir);
    onTestFinished(t.stop);
    expect(await t.task()).toMatchObject({ files: 2, additions: 1, deletions: 0, partial: true });
  });

  it('uses the actual default branch on remotes that name it something other than main', async ({
    onTestFinished,
  }) => {
    const r = await newRepo();
    r.git('update-ref', 'refs/remotes/origin/trunk', 'HEAD');
    r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
    r.git('switch', '-qc', 'feature');
    r.git('update-ref', 'refs/remotes/origin/feature', 'HEAD');
    const t = await fixture(r.dir);
    onTestFinished(t.stop);
    expect(await t.task()).toMatchObject({ base: 'origin/trunk', prBase: 'trunk', published: true });
  });

  it('works before a first commit', async ({ onTestFinished }) => {
    const r = await emptyRepo();
    await r.write('a', 'hello');
    r.git('add', 'a');
    await r.write('b', 'world');
    const t = await fixture(r.dir);
    onTestFinished(t.stop);
    expect(await t.task()).toMatchObject({ files: 2, additions: 2, head: null, base: null });
  });
});

describe('trusted checks', () => {
  it('runs only after explicit desktop trust, invalidates equal-count edits and stops trusting changed scripts', async ({
    onTestFinished,
  }) => {
    const r = await newRepo();
    const manifest = (test: string) =>
      r.write('package.json', JSON.stringify({ scripts: { test, pretest: 'exit 1', dev: 'exit 1' } }));
    await manifest(`node -e "console.log('ran test')"`);
    const t = await fixture(r.dir);
    onTestFinished(t.stop);
    const { repoId } = t;
    expect(await t.call('git.taskChecks', {}, device)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    const first = await t.task();
    expect(first.checks).toMatchObject({ automatic: false, state: 'unrun', scripts: [{ name: 'test' }] });
    await r.write('a.txt', 'new\n');
    expect(await t.checks('enable', first.revision)).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });
    expect(await t.checks('enable', (await t.task()).revision)).toMatchObject({
      ok: true,
      result: { automatic: true, state: 'running' },
    });
    expect((await t.until('passed')).checks.output).toContain('ran test');
    await r.write('a.txt', 'NEW\n');
    expect((await t.task()).checks.state).toBe('stale');
    const s = await t.sessions.create({ repoId, cwd: t.repo.path, provider: 'codex' });
    const turn = (statusLine: string) => {
      t.bus.emit('session.updated', { ...s, state: 'running' });
      t.bus.emit('session.updated', { ...s, state: 'idle', statusLine });
    };
    turn('stopped');
    expect((await t.task()).checks.state).toBe('stale');
    turn('your turn');
    await t.until('passed');
    await manifest('node -e "process.exit(3)"');
    turn('your turn');
    const changed = await t.task();
    expect(changed.checks).toMatchObject({ automatic: false, state: 'stale' });
    await t.checks('once', changed.revision);
    expect((await t.until('failed')).checks).toMatchObject({
      automatic: false,
      output: expect.stringContaining('test failed'),
    });
  });

  it('keeps daemon tokens out of checks and stops active children on shutdown', async ({
    onTestFinished,
  }) => {
    const r = await newRepo();
    const t = await fixture(r.dir);
    onTestFinished(t.stop);
    vi.stubEnv(`${APP_ENV_PREFIX}_DESKTOP_TOKEN`, 'private-daemon-token');
    await r.write(
      'package.json',
      JSON.stringify({
        scripts: {
          test: `node -e "console.log(process.env.${APP_ENV_PREFIX}_DESKTOP_TOKEN || 'sanitized'); setInterval(() => {}, 500)"`,
        },
      }),
    );
    await t.checks('once', (await t.task()).revision);
    const output = await eventually(async () => {
      const current = (await t.task()).checks.output;
      if (current?.includes('\nsanitized\n')) return current;
    });
    expect(output).not.toContain('private-daemon-token');
    await t.stop();
    expect(await t.call('git.task', { repoId: t.repoId })).toMatchObject({ ok: false });
  });

  it('invalidates edits made by the checks themselves and can cancel a running process', async ({
    onTestFinished,
  }) => {
    const r = await newRepo();
    const t = await fixture(r.dir);
    onTestFinished(t.stop);
    await r.write(
      'package.json',
      JSON.stringify({ scripts: { test: `node -e "require('fs').writeFileSync('a.txt', 'edited')"` } }),
    );
    await t.checks('once', (await t.task()).revision);
    await t.until('stale');
    await r.write(
      'package.json',
      JSON.stringify({ scripts: { test: 'node -e "setInterval(() => {}, 500)"' } }),
    );
    await t.checks('enable', (await t.task()).revision);
    await t.call('git.taskChecks', { repoId: t.repoId, action: 'disable' });
    await t.call('git.taskChecks', { repoId: t.repoId, action: 'cancel' });
    expect((await t.until('cancelled')).checks.automatic).toBe(false);
  });
});

describe('GitHub pull requests', () => {
  it('keeps failures, pending, skipped, missing and successful CI distinct', () => {
    expect(ciStatus([{ state: 'SUCCESS' }, { status: 'IN_PROGRESS', conclusion: '' }])).toBe('pending');
    expect(ciStatus([{ status: 'QUEUED' }, { conclusion: 'CANCELLED' }])).toBe('failed');
    expect(ciStatus([{ conclusion: 'SKIPPED' }])).toBe('none');
    expect(ciStatus([])).toBe('none');
    expect(ciStatus([{ conclusion: 'SUCCESS' }, { state: 'SUCCESS' }])).toBe('passed');
    expect(ciStatus([{ status: 'COMPLETED' }])).toBe('unknown');
  });

  it('looks up CI for the matching branch on origin and ignores forks of the same name', async ({
    onTestFinished,
  }) => {
    const r = await newRepo();
    r.git('remote', 'add', 'origin', 'https://github.com/org/repo.git');
    const t = await fixture(r.dir);
    onTestFinished(t.stop);
    const pr = {
      headRefName: 'feature',
      baseRefName: 'main',
      headRefOid: 'abcd',
      statusCheckRollup: [{ state: 'SUCCESS' }],
    };
    vi.spyOn(proc, 'taskProcess').mockResolvedValue({
      code: 0,
      stderr: '',
      stdout: JSON.stringify([
        { ...pr, number: 1, isCrossRepository: true },
        { ...pr, number: 2, isCrossRepository: false },
      ]),
    });
    expect(
      await t.call('git.pullRequest', { repoId: t.repoId, branch: 'feature', github: 'org/repo' }),
    ).toMatchObject({
      ok: true,
      result: { number: 2, head: 'abcd', ci: 'passed', url: 'https://github.com/org/repo/pull/2' },
    });
  });

  it('uses the confirmed exact commit and origin and refuses stale confirmations before pushing', async ({
    onTestFinished,
  }) => {
    const r = await newRepo();
    r.git('switch', '-qc', 'feature');
    vi.stubEnv('GIT_ALLOW_PROTOCOL', 'file');
    r.git('remote', 'add', 'origin', 'git@github.com:org/repo.git');
    const t = await fixture(r.dir);
    onTestFinished(t.stop);
    const git = runner.runGit;
    const run = vi
      .spyOn(runner, 'runGit')
      .mockImplementation(async (dir, args, opts) =>
        args.includes('push')
          ? { exitCode: 0, stdout: '', stderr: '', command: 'push' }
          : git(dir, args, opts),
      );
    const cli = vi.spyOn(proc, 'taskProcess').mockImplementation(async (_, __, args) => ({
      code: 0,
      stderr: '',
      stdout:
        args[1] === 'list'
          ? '[]'
          : args[1] === 'view'
            ? '{"defaultBranchRef":{"name":"main"}}'
            : 'https://github.com/org/repo/pull/42',
    }));
    const first = await t.task();
    expect(first.github).toBe('org/repo');
    const p = {
      github: 'org/repo',
      branch: 'feature',
      base: 'main',
      repoId: t.repoId,
      revision: first.revision,
      title: 'X',
      body: '$(echo body)',
      confirm: true,
    };
    await r.write('a.txt', 'new');
    expect(await t.call('git.createPullRequest', p)).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });
    expect(run.mock.calls.some(([, args]) => args.includes('push'))).toBe(false);
    await r.write('a.txt', 'one\ntwo\nthree\n');
    expect(await t.call('git.createPullRequest', p)).toMatchObject({
      ok: true,
      result: { number: 42, head: first.head },
    });
    expect(run.mock.calls.find(([, args]) => args.includes('push'))?.[1]).toContain(
      `${first.head}:refs/heads/feature`,
    );
    expect(cli.mock.lastCall?.[2]).toEqual([
      'pr',
      'create',
      '--repo',
      'github.com/org/repo',
      '--head',
      'feature',
      '--base',
      'main',
      '--title',
      'X',
      '--body',
      p.body,
    ]);
    r.git('remote', 'set-url', '--push', 'origin', 'https://github.com/org/other.git');
    expect(await t.call('git.createPullRequest', p)).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });
  });
});
