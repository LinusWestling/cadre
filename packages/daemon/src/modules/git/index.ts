import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import type { Router } from '../../core/router.ts';
import { reviewSource, reviewTypePaths, trackedDiff } from './changes.ts';
import { commitTask, mergeInto } from './mergeBack.ts';
import * as ops from './ops.ts';
import { createPullRequest, listIssues, pullRequest } from './pullRequest.ts';
import { GitError } from './runner.ts';
import { checkoutSnapshot, githubOrigin, taskResult } from './task.ts';
import { projectChecks } from './taskChecks.ts';
import { RepoWatchers } from './watcher.ts';

export { readHead } from './status.ts';

/** Read methods turn a failed git into a typed `git_failed` error. */
async function read<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof GitError) return fail('git_failed', e.message, { command: e.result.command });
    throw e;
  }
}

/**
 * Git module (workstream W1). Every action answers with a `GitOpResult` carrying git's own output,
 * so the UI can show the result or the error (D10). Write methods poke the watcher so `git.changed`
 * arrives right away; the watcher also reports changes made outside the app (agents, terminals).
 */
export function registerGit(router: Router, ctx: DaemonContext): void {
  const watchers = new RepoWatchers(ctx.bus, ctx.log.child('git-watch'));

  const shutdown = new AbortController();
  const checks = projectChecks(ctx, (repo) => watchers.poke(repo));
  ctx.onStop.push(() => {
    shutdown.abort();
    watchers.closeAll();
  });

  const repoOf = async (repoId: string, watch = true) => {
    const info = await ctx.repos.requireLocation(repoId);
    if (shutdown.signal.aborted) fail('conflict', 'The app is closing.');
    if (info.kind === 'folder') fail('not_a_repo', `${info.name} is a folder, not a git repository`);
    const repo = { id: info.id, path: info.path };
    if (watch) void watchers.ensure(repo);
    return repo;
  };
  /** Run a write op, then notify clients immediately. */
  const write = async (
    repoId: string,
    fn: (r: ops.RepoRef) => Promise<import('@aieditor/shared').GitOpResult>,
  ) => {
    const repo = await repoOf(repoId);
    try {
      return await fn(repo);
    } finally {
      void watchers.poke(repo);
    }
  };

  // Keep checkout switches, staging, commits and merges in request order for each worktree.
  const indexWrites = new Map<string, Promise<unknown>>();
  const writeIndex = (repoId: string, fn: Parameters<typeof write>[1]) => {
    const next = (indexWrites.get(repoId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => write(repoId, fn));
    indexWrites.set(repoId, next);
    return next.finally(() => {
      if (indexWrites.get(repoId) === next) indexWrites.delete(repoId);
    });
  };

  router.register('git.task', ({ repoId, base }) =>
    read(async () => {
      const repo = await repoOf(repoId);
      const snapshot = await checkoutSnapshot(repo);
      return taskResult(repo, snapshot, checks.state(repo, snapshot), base);
    }),
  );
  router.register('git.taskChecks', (p) => read(async () => checks.change(await repoOf(p.repoId), p)));
  router.register('git.issueSource', ({ repoId }) =>
    read(async () => (await githubOrigin((await repoOf(repoId, false)).path)) ?? null),
  );
  const searches = new Map<string, AbortController>();
  router.register('git.cancelIssueSearch', ({ searchId }, caller) => {
    searches.get(caller.clientId + searchId)?.abort();
    return null;
  });
  router.register('git.listIssues', async (p, caller) => {
    const key = caller.clientId + p.searchId;
    searches.get(key)?.abort();
    const search = new AbortController();
    searches.set(key, search);
    try {
      return await read(() =>
        listIssues(ctx.config.dataDir, p, AbortSignal.any([shutdown.signal, search.signal])),
      );
    } finally {
      if (searches.get(key) === search) searches.delete(key);
    }
  });
  router.register('git.pullRequest', (p) =>
    read(async () => pullRequest(await repoOf(p.repoId), p, shutdown.signal)),
  );
  router.register('git.createPullRequest', (p) =>
    read(async () => {
      const repo = await repoOf(p.repoId);
      try {
        return await createPullRequest(repo, p, shutdown.signal);
      } finally {
        void watchers.poke(repo);
      }
    }),
  );

  // A chat's project can be the main repository even when the agent works in a different checkout.
  // Never take a path from the phone or fall back to the project if that checkout disappeared.
  const connectRepo = async (repoId: string, sessionId?: string) => {
    if (!sessionId) return repoOf(repoId, false);
    const session = ctx.sessions.get(sessionId);
    if (!session || session.repoId !== repoId) return fail('not_found', 'No such session in this project.');
    const { worktreePath } = session;
    const info = await ctx.repos.inspectLocation(worktreePath);
    if (
      shutdown.signal.aborted ||
      info.path !== worktreePath ||
      ctx.sessions.get(sessionId)?.worktreePath !== worktreePath
    )
      return fail('conflict', 'The session checkout changed.');
    return { id: info.id, path: info.path };
  };
  router.register('git.status', async ({ repoId, sessionId, peek }, caller) => {
    if (sessionId && !caller.connect) return fail('forbidden', 'This request requires Connect.');
    return read(async () =>
      ops.fullStatus(caller.connect ? await connectRepo(repoId, sessionId) : await repoOf(repoId, !peek)),
    );
  });
  router.register('git.trackedDiff', async ({ repoId, sessionId, path, staged }, caller) => {
    if (!caller.connect) return fail('forbidden', 'This request requires Connect.');
    return read(async () => trackedDiff(await connectRepo(repoId, sessionId), path, staged));
  });
  router.register('git.diffList', async ({ repoId, ...q }) =>
    read(async () => ops.diffList(await repoOf(repoId), q)),
  );
  router.register('git.diff', async ({ repoId, ...q }) =>
    read(async () => ops.diffFiles(await repoOf(repoId), q)),
  );
  router.register('git.stage', ({ repoId, paths, hunks }) =>
    writeIndex(repoId, (r) => ops.stage(r, paths, hunks)),
  );
  router.register('git.unstage', ({ repoId, paths, hunks }) =>
    writeIndex(repoId, (r) => ops.unstage(r, paths, hunks)),
  );
  router.register('git.discard', ({ repoId, paths, hunks }) =>
    write(repoId, (r) => ops.discard(r, paths, hunks)),
  );
  router.register('git.commit', ({ repoId, message, amend, stageAllAtRevision }) =>
    writeIndex(repoId, (r) =>
      stageAllAtRevision
        ? read(() => commitTask(r, message, stageAllAtRevision))
        : ops.commit(r, message, { amend }),
    ),
  );
  router.register('git.fetch', ({ repoId, remote }) => write(repoId, (r) => ops.fetchRemote(r, remote)));
  router.register('git.pull', ({ repoId, ffOnly }) => write(repoId, (r) => ops.pull(r, ffOnly)));
  router.register('git.push', ({ repoId, setUpstream, remote }) =>
    write(repoId, (r) => ops.push(r, { setUpstream, remote })),
  );
  router.register('git.branches', async ({ repoId }) => read(async () => ops.branches(await repoOf(repoId))));
  router.register('git.checkout', ({ repoId, ref }) => writeIndex(repoId, (r) => ops.checkout(r, ref)));
  router.register('git.branch.create', ({ repoId, name, from, checkout }) =>
    writeIndex(repoId, (r) => ops.createBranch(r, name, from, checkout ?? true)),
  );
  router.register('git.branch.delete', ({ repoId, name, force }) =>
    write(repoId, (r) => ops.deleteBranch(r, name, force)),
  );
  router.register('git.activity', async ({ repoId, days }) =>
    read(async () => ops.activity(await repoOf(repoId), days)),
  );
  router.register('git.log', async ({ repoId, ...q }) => read(async () => ops.log(await repoOf(repoId), q)));
  router.register('git.reviewTypePaths', (p) =>
    read(async () => reviewTypePaths((await repoOf(p.repoId, false)).path, p, shutdown.signal)),
  );
  router.register('git.reviewSource', (p) =>
    read(async () => reviewSource((await repoOf(p.repoId, false)).path, p)),
  );
  router.register('git.show', async ({ repoId, ref, path }) => ops.showFile(await repoOf(repoId), ref, path));
  router.register('git.stash.list', async ({ repoId }) =>
    read(async () => ops.stashList(await repoOf(repoId))),
  );
  router.register('git.stash.push', ({ repoId, message, includeUntracked }) =>
    write(repoId, (r) => ops.stashPush(r, message, includeUntracked)),
  );
  router.register('git.stash.pop', ({ repoId, index }) => write(repoId, (r) => ops.stashPop(r, index)));
  router.register('git.stash.apply', ({ repoId, index }) => write(repoId, (r) => ops.stashApply(r, index)));
  router.register('git.stash.drop', ({ repoId, index }) => write(repoId, (r) => ops.stashDrop(r, index)));
  router.register('git.merge', ({ repoId, ref, expectedBranch }) =>
    writeIndex(repoId, (r) =>
      expectedBranch ? read(() => mergeInto(r, ref, expectedBranch)) : ops.merge(r, ref),
    ),
  );
  router.register('git.merge.preview', async ({ repoId, ref }) =>
    read(async () => ops.mergePreview(await repoOf(repoId), ref)),
  );
  router.register('git.merge.abort', ({ repoId }) => write(repoId, (r) => ops.mergeAbort(r)));
  router.register('git.conflicts', async ({ repoId }) =>
    read(async () => ops.conflicts(await repoOf(repoId))),
  );
  router.register('git.resolve', ({ repoId, path, content, remove, side }) =>
    write(repoId, (r) => ops.resolve(r, path, content, remove, side)),
  );
}
export { recentIssues } from './pullRequest.ts';
