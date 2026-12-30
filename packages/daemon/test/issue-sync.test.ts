import { DESKTOP_ONLY_TOPICS, type PlanIssue, planIssue } from '@aieditor/shared';
import { expect, it, onTestFinished, vi } from 'vitest';
import { recentIssues } from '../src/modules/git/pullRequest.ts';
import { registerPlan } from '../src/modules/plan/index.ts';
import { pollImports } from '../src/modules/plan/pollImports.ts';
import type { IssueReader } from '../src/modules/plan/sync.ts';
import { registerSettings } from '../src/modules/settings/index.ts';
import { device, testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';

const repo = 'team/repo';
function row(number: number) {
  return planIssue.parse({
    key: 'github.com:node' + number,
    repo,
    number,
    title: 'External ' + number,
    url: 'https://github.com/' + repo + '/issues/' + number,
  });
}
async function setup(read: IssueReader, dataDir?: string) {
  const t = await testContext({ dataDir });
  registerSettings(t.router, t.ctx);
  registerPlan(t.router, t.ctx, read);
  const stop = async () => {
    for (const hook of t.ctx.onStop.splice(0)) await hook();
  };
  onTestFinished(stop);
  const change = (action: string) => t.call('plan.syncIssues', { repo: repo.toUpperCase(), action });
  return { ...t, stop, change, plan: t.ctx.plan };
}
it('opts in on desktop only, commits rows and checkpoint together, resumes without restoring deleted or edited issues', async () => {
  const read = vi.fn<IssueReader>(async () => [row(1), row(2), row(2)]);
  const { change, plan, call, stop, dataDir, events } = await setup(read);
  expect(read).not.toHaveBeenCalled();
  for (const method of ['plan.syncStatus', 'plan.syncIssues'] as const)
    expect(await call(method, { repo, action: 'enable' }, device)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  expect(DESKTOP_ONLY_TOPICS.has('plan.sync')).toBe(true);
  expect(await change('enable')).toMatchObject({ ok: true });
  await eventually(() => plan.feeds[0]?.lastSync);
  expect(read.mock.calls[0]?.slice(1, 3)).toEqual([repo, plan.feeds[0]?.enabledAt]);
  expect(plan.feeds[0]?.added).toBe(2);
  expect(events.filter((e) => e.topic === 'plan.sync').at(-1)?.data).toMatchObject([
    { busy: false, added: 2 },
  ]);
  const [one, two] = plan.todos();
  await plan.archive('todos', { id: one!.id, revision: 1, archived: true });
  await plan.purge('todos', [{ id: one!.id, revision: 2 }]);
  await plan.save('todos', { id: two!.id, revision: 1, text: 'Local', tags: [] });
  await stop();
  const next = await setup(async () => [row(1), row(2), row(3)], dataDir);
  await eventually(() => next.plan.feeds[0]?.added === 1);
  expect(next.plan.todos().map((t) => t.text)).toEqual(['Local', 'External 3']);
  expect(next.plan.todos()[0]?.source?.trust).toBe('untrusted');
  expect(await next.change('disable')).toMatchObject({ ok: true });
  expect(next.plan.feeds).toEqual([]);
  expect(next.plan.todos()).toHaveLength(2);
});
it('coalesces requests, retries from the same checkpoint and cancels late responses on disable and shutdown', async () => {
  let release: (value: PlanIssue[]) => void = () => {};
  const read = vi.fn<IssueReader>(
    async () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  read.mockRejectedValueOnce(Error('private diagnostic'));
  const { change, plan, call, stop } = await setup(read);
  await change('enable');
  await eventually(async () => JSON.stringify(await call('plan.syncStatus', {})).includes('Sync failed'));
  expect(JSON.stringify(await call('plan.syncStatus', {}))).not.toContain('private diagnostic');
  expect(plan.feeds[0]?.lastSync).toBeNull();
  await change('now');
  await change('now');
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.calls[1]?.[2]).toBe(read.mock.calls[0]?.[2]);
  const disabling = change('disable');
  await eventually(() => read.mock.calls[1]?.[3].aborted);
  release([row(1)]);
  await disabling;
  await change('enable');
  const stopping = stop();
  expect(read.mock.calls[2]?.[3].aborted).toBe(true);
  release([row(1)]);
  await stopping;
  expect(plan.todos()).toEqual([]);
});
it('backs off after failure, resets on success and removes its timer', async () => {
  vi.useFakeTimers();
  try {
    const read = vi.fn(async () => [1]).mockRejectedValueOnce(Error());
    const commit = vi.fn(async () => {});
    const job = pollImports({ intervalMs: 10, read, commit, changed: () => {} });
    job.run();
    await vi.advanceTimersByTimeAsync(19);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(11);
    expect(commit).toHaveBeenCalledTimes(2);
    await job.stop();
    await vi.advanceTimersByTimeAsync(50);
    expect(read).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});
it('requests metadata only, paginates to the inclusive boundary and rejects partial responses', async () => {
  const page = (ms: number, hasNextPage = true) =>
    JSON.stringify({
      data: {
        repository: {
          issues: {
            nodes: [{ ...row(ms), id: 'node' + ms, createdAt: new Date(ms).toISOString() }],
            pageInfo: { hasNextPage, endCursor: 'next' },
          },
        },
      },
    });
  const run = vi.fn(async () => page(1)).mockResolvedValueOnce(page(2));
  const fetch = () => recentIssues('.', repo, 2, new AbortController().signal, run);
  expect(await fetch()).toEqual([row(2)]);
  const args = JSON.stringify(run.mock.calls);
  expect(args).toContain('cursor=next');
  expect(args).toContain('states:[OPEN]');
  expect(args).not.toMatch(/body|comments|pullRequests/);
  for (const bad of [
    '{"errors":[{}]}',
    page(2, false).replace('github.com/team', 'github.com/wrong'),
    page(2, false).replace('1970-01', 'oops'),
  ]) {
    run.mockResolvedValueOnce(bad);
    await expect(fetch()).rejects.toThrow();
  }
});

it('rechecks receipts when a manual import is deleted during an automatic read', async () => {
  let release!: (rows: PlanIssue[]) => void;
  const { plan, change } = await setup(
    async () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await change('enable');
  await plan.importIssues({ issues: [row(4), row(5)] });
  const { id } = plan.todos()[0]!;
  await plan.archive('todos', { id, revision: 1, archived: true });
  await plan.purge('todos', [{ id, revision: 2 }]);
  release([row(4), row(5), row(6)]);
  await eventually(() => plan.feeds[0]?.lastSync);
  expect(plan.todos().map((t) => t.source?.number)).toEqual([5, 6]);
  expect(plan.feeds[0]?.added).toBe(1);
  expect(await plan.importIssues({ issues: [row(4)] })).toEqual({ added: 1, skipped: 0 });
});

it('stops a large backlog at the page budget and reports recovery without moving the checkpoint', async () => {
  let n = 0;
  const read: IssueReader = (dir, name, since, signal) =>
    recentIssues(dir, name, since, signal, async () =>
      JSON.stringify({
        data: {
          repository: {
            issues: {
              nodes: [{ ...row(1), id: 'node', createdAt: new Date(since).toISOString() }],
              pageInfo: { hasNextPage: true, endCursor: String(++n) },
            },
          },
        },
      }),
    );
  const { change, call, plan } = await setup(read);
  await change('enable');
  await eventually(async () => JSON.stringify(await call('plan.syncStatus', {})).includes('1,000'));
  expect(n).toBe(20);
  expect(plan.feeds[0]?.lastSync).toBeNull();
  expect(plan.todos()).toEqual([]);
});

it('defaults to hourly, reschedules sleeping jobs from the previous completion and persists for restart', async () => {
  const read = vi.fn<IssueReader>(async () => []);
  const t = await setup(read);
  expect(t.settings.get().githubPollMinutes).toBe(60);
  const change = (githubPollMinutes: number) => t.call('settings.set', { patch: { githubPollMinutes } });
  vi.useFakeTimers();
  try {
    await t.change('enable');
    await vi.advanceTimersByTimeAsync(0);
    await t.plan.drain();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(30 * 60000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(await change(45)).toMatchObject({ ok: true });
    await vi.advanceTimersByTimeAsync(15 * 60000 - 1);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await t.plan.drain();
    expect(read).toHaveBeenCalledTimes(2);
    await t.stop();
    const next = await setup(read, t.dataDir);
    expect(next.settings.get().githubPollMinutes).toBe(45);
    await vi.advanceTimersByTimeAsync(0);
    await next.plan.drain();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(45 * 60000);
    expect(read).toHaveBeenCalledTimes(4);
    await next.stop();
    await vi.advanceTimersByTimeAsync(90 * 60000);
    expect(read).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
  }
});
it('changes the delay during an active read without cancelling it or overlapping jobs', async () => {
  vi.useFakeTimers();
  try {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = vi.fn(() => pending);
    const job = pollImports({ intervalMs: 60000, read, commit: async () => {}, changed: () => {} });
    job.run();
    await vi.advanceTimersByTimeAsync(1);
    job.setIntervalMs(1000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(read).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(999);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(2);
    job.setIntervalMs(5000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(read).toHaveBeenCalledTimes(2);
    job.setIntervalMs(1000);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(3);
    await job.stop();
  } finally {
    vi.useRealTimers();
  }
});
