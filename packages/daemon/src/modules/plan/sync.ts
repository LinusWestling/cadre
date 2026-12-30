import type { IssueSync, ParsedParams, PlanIssue } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail, RpcFailure } from '../../core/errors.ts';
import { pollImports } from './pollImports.ts';
import { feedSince } from './store.ts';

export type IssueReader = (
  dir: string,
  repo: string,
  since: number,
  signal: AbortSignal,
) => Promise<PlanIssue[]>;

export function issueSync({ config, plan, bus, onStop }: DaemonContext, read: IssueReader) {
  const jobs = new Map<string, ReturnType<typeof pollImports>>();
  let stopped = false;
  const overflow = new Set<string>();
  function status(): IssueSync[] {
    return plan.feeds.map((feed) => {
      const state = jobs.get(feed.repo)?.status();
      return {
        ...feed,
        busy: state?.busy ?? false,
        ...(state?.failed
          ? {
              error: overflow.has(feed.repo)
                ? 'More than 1,000 issues to check. Import older issues manually, then disable and re-enable to start fresh.'
                : 'Sync failed. Check GitHub access and retry.',
            }
          : {}),
      };
    });
  }
  function changed() {
    bus.emit('plan.sync', status());
  }
  function start(repo: string) {
    if (stopped || jobs.has(repo)) return;
    const job = pollImports({
      intervalMs: 15 * 60_000,
      changed,
      async read(signal) {
        const feed = plan.feeds.find((f) => f.repo === repo);
        if (!feed) return fail('conflict', 'Import disabled.');
        const started = Date.now();
        overflow.delete(repo);
        try {
          const issues = await read(config.dataDir, repo, feedSince(feed), signal);
          return { feed, started, issues };
        } catch (error) {
          if (
            !signal.aborted &&
            error instanceof RpcFailure &&
            (error.data as { reason?: string } | undefined)?.reason === 'window_limit'
          )
            overflow.add(repo);
          throw error;
        }
      },
      commit: ({ feed, started, issues }, signal) => plan.importIssues({ issues }, { feed, started, signal }),
    });
    jobs.set(repo, job);
    job.run();
  }
  for (const feed of plan.feeds) start(feed.repo);
  onStop.push(async () => {
    stopped = true;
    await Promise.all([...jobs.values()].map((job) => job.stop()));
    await plan.drain();
  });
  async function change({ action, repo }: ParsedParams<'plan.syncIssues'>) {
    repo = repo.toLowerCase();
    if (stopped) return fail('conflict', 'Shutting down.');
    if (action === 'now') {
      const job = jobs.get(repo);
      if (!job) return fail('conflict', 'Automatic import is off.');
      job.run();
    } else {
      await plan.configure(repo, action === 'enable');
      if (action === 'enable') start(repo);
      else {
        const job = jobs.get(repo);
        overflow.delete(repo);
        jobs.delete(repo);
        await job?.stop();
        changed();
      }
    }
    return null;
  }
  return { status, change };
}
