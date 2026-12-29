import type { RepoInfo, SessionSummary } from '@aieditor/shared';
import { useState } from 'react';
import { useRpc } from '../../api/hooks.ts';
import { Avatar, Icon } from '../../design/Icon.tsx';
import { checkoutBusy } from '../../domains/git/mergeBack.ts';
import { useSessions } from '../../domains/sessions/data.ts';
import { useApp } from '../../state/app.tsx';
import { useWorktreeActions, useWorktrees } from './worktrees.ts';

const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

/**
 * cr-worktree header: Code review pointed at a linked worktree. Keeps it obvious which checkout
 * this is, and offers merge-back (W1's git methods) or discarding the worktree. Renders nothing on
 * the main checkout.
 */
export function WorktreeBanner({ repo }: { repo: RepoInfo }) {
  const { api } = useApp();
  const chats = useSessions();
  const { list, reload } = useWorktrees(repo.isWorktree ? repo.id : undefined);
  const { busy, merge, discard, openInReview } = useWorktreeActions(list, reload);
  const [confirm, setConfirm] = useState(false);
  const wt = list.find((w) => w.repoId === repo.id);
  const main = list.find((w) => w.isMain);
  const session = useRpc('session.get', wt?.sessionId ? { sessionId: wt.sessionId } : null).data?.summary as
    | SessionSummary
    | undefined;
  if (!repo.isWorktree || !wt) return null;
  const base = wt.baseBranch ?? main?.branch ?? 'main';
  const title = wt.sessionTitle ?? session?.title;
  return (
    <div className="banner" data-testid="wt-banner">
      {session ? <Avatar provider={session.provider} /> : <Icon name="wt" />}
      <span className="ell">
        {title ? (
          <>
            Worktree of <b>{title}</b>
            {session
              ? ` · ${session.state === 'done' || session.state === 'idle' ? 'updated' : session.state} ${ago(session.updatedAt)}`
              : ''}
          </>
        ) : (
          <>
            Worktree <b className="mono">{wt.branch}</b>
          </>
        )}
      </span>
      <span className="sp" />
      <button type="button" className="btn sm ghost" onClick={() => openInReview(main?.repoId)}>
        Back to main checkout
      </button>
      {checkoutBusy(wt.path, chats.list) ? (
        <span className="t3 xs">Agent working</span>
      ) : confirm ? (
        <>
          <span className="sm bad-t">Delete {wt.branch} and its changes?</span>
          <button
            type="button"
            className="btn sm danger"
            disabled={busy || !main?.repoId}
            onClick={() => main?.repoId && discard(wt, main.repoId)}
          >
            Discard
          </button>
          <button type="button" className="btn sm ghost" onClick={() => setConfirm(false)}>
            Keep
          </button>
        </>
      ) : (
        <button
          type="button"
          className="btn sm ghost danger"
          disabled={api.role !== 'desktop'}
          onClick={() => setConfirm(true)}
        >
          Discard worktree…
        </button>
      )}
      <button
        type="button"
        className="btn sm pri"
        disabled={busy || api.role !== 'desktop'}
        onClick={() => merge(wt)}
        data-testid="wt-merge"
      >
        <Icon name="merge" size="s" />
        Merge into {base}
      </button>
    </div>
  );
}
