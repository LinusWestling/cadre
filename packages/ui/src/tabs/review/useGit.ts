import type { GitOpResult, GitStatus, MethodName, MethodParams } from '@aieditor/shared';
import { useCallback, useRef } from 'react';
import { ApiError } from '../../api/client.ts';
import { baseName } from '../../domains/git/logic.ts';
import { type AskTarget, gitFailurePrompt } from '../../domains/sessions/askAi.ts';
import { useStartAsk } from '../../domains/sessions/startAsk.ts';
import { useApp } from '../../state/app.tsx';
import { pushToast, type ToastAction } from './gitToast.tsx';
import { reviewWrites } from './reviewWrites.ts';
import { remoteOf, sendReviewCmd } from './util.ts';

type OpMethod =
  | 'git.stage'
  | 'git.unstage'
  | 'git.discard'
  | 'git.commit'
  | 'git.fetch'
  | 'git.pull'
  | 'git.push'
  | 'git.checkout'
  | 'git.branch.create'
  | 'git.branch.delete'
  | 'git.stash.push'
  | 'git.stash.pop'
  | 'git.stash.apply'
  | 'git.stash.drop'
  | 'git.merge'
  | 'git.merge.abort'
  | 'git.resolve';

/** Methods whose success needs no toast: the list simply updates. */
const QUIET = new Set<OpMethod>(['git.stage', 'git.unstage', 'git.discard', 'git.resolve']);

const outputOf = (r: GitOpResult): string => [r.stderr, r.stdout].filter(Boolean).join('\n');

function successTitle(
  m: OpMethod,
  r: GitOpResult,
  status: GitStatus | undefined,
  params?: Record<string, unknown>,
): string {
  switch (m) {
    case 'git.stage':
    case 'git.unstage': {
      const verb = m === 'git.stage' ? 'Staged' : 'Unstaged';
      const paths = params?.paths;
      if (!Array.isArray(paths)) return `${verb} all changes`;
      return paths.length === 1 ? `${verb} ${baseName(paths[0])}` : `${verb} ${paths.length} paths`;
    }
    case 'git.fetch':
      return `Fetched ${remoteOf(status?.branch.upstream)}`;
    case 'git.commit': {
      const oid = /\[[^\]]+? ([0-9a-f]{7,})\]/.exec(r.stdout)?.[1];
      return oid ? `Committed ${oid}` : 'Committed';
    }
    case 'git.push':
      return status?.branch.upstream ? `Pushed to ${status.branch.upstream}` : 'Pushed';
    case 'git.pull':
      return /Already up to date/i.test(r.stdout) ? 'Already up to date' : 'Pulled';
    case 'git.checkout':
      return `Switched to ${status?.branch.branch ?? 'detached HEAD'}`;
    case 'git.branch.create':
      return `Created ${typeof params?.name === 'string' ? params.name : (status?.branch.branch ?? 'branch')}`;
    case 'git.branch.delete':
      return 'Deleted branch';
    case 'git.stash.push':
      return /No local changes/i.test(r.stdout) ? 'Nothing to stash' : 'Stashed changes';
    case 'git.discard':
      return 'Discarded';
    case 'git.stash.pop':
      return 'Popped stash';
    case 'git.stash.apply':
      return 'Applied stash';
    case 'git.stash.drop':
      return 'Dropped stash';
    case 'git.merge':
      return /Already up to date/i.test(r.stdout) ? 'Already up to date' : 'Merged';
    case 'git.merge.abort':
      return 'Merge aborted';
    default:
      return 'Done';
  }
}

function failureTitle(m: OpMethod, r: GitOpResult): string {
  const out = `${r.stderr}\n${r.stdout}`;
  switch (m) {
    case 'git.push':
      if (/rejected|non-fast-forward|fetch first/i.test(out))
        return 'Push rejected: the remote has new commits';
      if (/no upstream/i.test(out)) return 'Push failed: this branch has no upstream yet';
      return 'Push failed';
    case 'git.pull':
      return /CONFLICT|Automatic merge failed/i.test(out)
        ? 'Pull stopped: conflicts to resolve'
        : /Not possible to fast-forward/i.test(out)
          ? 'Pull refused: histories diverged'
          : 'Pull failed';
    case 'git.merge':
      return /CONFLICT|Automatic merge failed/i.test(out)
        ? 'Merge stopped: conflicts to resolve'
        : 'Merge failed';
    case 'git.checkout':
      return 'Could not switch branch';
    case 'git.branch.delete':
      return /not fully merged/i.test(out)
        ? 'Branch not deleted: it has unmerged commits'
        : 'Could not delete the branch';
    case 'git.commit':
      return /nothing (added )?to commit/i.test(out) ? 'Nothing to commit' : 'Commit failed';
    case 'git.fetch':
      return 'Fetch failed';
    case 'git.stash.pop':
      return /CONFLICT/i.test(out) ? 'Stash applied with conflicts' : 'Could not pop stash';
    case 'git.stash.apply':
      return /CONFLICT/i.test(out) ? 'Stash applied with conflicts' : 'Could not apply stash';
    default:
      return `${m.replace('git.', 'Git ')} failed`;
  }
}

export interface RunOpts {
  /** Force a success toast for an otherwise quiet method, or silence a noisy one. */
  toast?: boolean;
  /** Extra actions on the success toast (e.g. Push N after a commit). */
  successActions?: (r: GitOpResult) => ToastAction[];
}

export type RemoteOp = 'git.fetch' | 'git.pull' | 'git.push';
const isRemote = (m: string): m is RemoteOp => m === 'git.fetch' || m === 'git.pull' || m === 'git.push';

/**
 * The fetch, pull or push under way per repository. Every caller goes through `run` (toolbar, commit and push, a
 * toast's button), so they all show in the toolbar and none starts next to another: a later one waits its turn.
 */
export const remoteOps = createRemoteOps();
export function createRemoteOps() {
  let ops: ReadonlyMap<string, RemoteOp> = new Map();
  const last = new Map<string, Promise<unknown>>();
  const subs = new Set<() => void>();
  const set = (next: ReadonlyMap<string, RemoteOp>) => {
    ops = next;
    for (const f of subs) f();
  };
  return {
    of: (repoId: string | undefined): RemoteOp | undefined => (repoId ? ops.get(repoId) : undefined),
    subscribe(f: () => void) {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    run<R>(repoId: string, op: RemoteOp, fn: () => Promise<R>): Promise<R> {
      const start = async () => {
        set(new Map(ops).set(repoId, op));
        try {
          return await fn();
        } finally {
          set(new Map([...ops].filter(([id]) => id !== repoId)));
        }
      };
      const before = last.get(repoId);
      const turn = before ? before.then(start) : start();
      const settled = turn.then(
        () => {},
        () => {},
      );
      last.set(repoId, settled);
      void settled.then(() => {
        if (last.get(repoId) === settled) last.delete(repoId);
      });
      return turn;
    },
  };
}

/** Start a session in this checkout with a first message, and open its chat. */
export function useAskAgent() {
  const { start, openChat } = useStartAsk();
  return async (title: string, prompt: (t: AskTarget) => string): Promise<void> => {
    const id = await start(title, prompt);
    if (id) openChat(id);
  };
}

/**
 * Runs a git action for the open repo and always shows what happened: success fades, errors stay
 * with git's raw output and a sensible next step (D10). Never offers a force-push.
 */
export function useGit() {
  const { api, repo } = useApp();
  const ask = useAskAgent();
  const askRef = useRef(ask);
  askRef.current = ask;
  const repoId = repo?.id;

  const run = useCallback(
    async (
      method: OpMethod,
      params: Record<string, unknown> = {},
      opts: RunOpts = {},
    ): Promise<GitOpResult | undefined> => {
      if (!repoId) return undefined;
      // Branch menus, keyboard commands and toast actions can outlive the review tab.
      if (reviewWrites.blocks(repoId, method)) {
        pushToast({
          ok: false,
          title: 'Git operation in progress',
          output: 'Wait for staging or committing to finish, then try again.',
        });
        return undefined;
      }
      let r: GitOpResult;
      try {
        const call = () =>
          api.call(
            method as MethodName,
            { repoId, ...params } as MethodParams<MethodName>,
          ) as Promise<GitOpResult>;
        r = isRemote(method) ? await remoteOps.run(repoId, method, call) : await call();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        pushToast({
          ok: false,
          title:
            e instanceof ApiError && e.code === 'conflict'
              ? 'The files changed, refresh and try again'
              : `${method} failed`,
          output: msg,
        });
        return undefined;
      }
      const copy: ToastAction = {
        label: 'Copy output',
        icon: 'copy',
        run: () => void navigator.clipboard?.writeText(`$ ${r.command}\n${outputOf(r)}`),
      };
      const askAgent: ToastAction = {
        label: 'Ask an agent',
        run: () =>
          void askRef.current(failureTitle(method, r), (t) =>
            gitFailurePrompt(r.command, outputOf(r), t.prefix),
          ),
      };
      if (r.ok) {
        const show = opts.toast ?? !QUIET.has(method);
        if (show) {
          const actions = opts.successActions?.(r) ?? [];
          pushToast({
            ok: true,
            title: successTitle(method, r, r.status, params as Record<string, unknown>),
            command: r.command,
            output: outputOf(r),
            ...(actions.length ? { actions } : {}),
          });
        }
        return r;
      }
      const actions: ToastAction[] = [];
      const out = `${r.stderr}\n${r.stdout}`;
      if (method === 'git.push' && /rejected|non-fast-forward|fetch first/i.test(out)) {
        actions.push({
          label: 'Pull (merge)',
          icon: 'down',
          primary: true,
          run: () => void run('git.pull'),
        });
      }
      actions.push(copy);
      if (method === 'git.push' || method === 'git.pull' || method === 'git.merge') actions.push(askAgent);
      pushToast({
        ok: false,
        title: failureTitle(method, r),
        command: r.command,
        output: outputOf(r),
        actions,
      });
      if (method === 'git.pull' || method === 'git.merge') sendReviewCmd('changes');
      return r;
    },
    [api, repoId],
  );
  return run;
}
