import type { SessionSummary, WorktreeInfo } from '@aieditor/shared';
import { useMemo, useState } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { PortalPopover } from '../../design/Popover.tsx';
import { useRepoBranches } from '../../domains/git/data.ts';
import { branchRows, checkoutBranch } from '../../domains/git/logic.ts';

/**
 * The branch the session's checkout is on, in its chat header. A click lists the repository's other branches,
 * read-only: switching is the agent's job (it may be mid-task in that checkout).
 */
export function SessionBranch({
  s,
  worktrees,
}: {
  s: Pick<SessionSummary, 'repoId' | 'worktreePath'>;
  worktrees: WorktreeInfo[];
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const branch = checkoutBranch(worktrees, s.worktreePath);
  // Loaded fresh each time the list opens.
  const list = useRepoBranches(s.repoId, !!anchor);
  const rows = useMemo(() => branchRows(list.data ?? [], branch), [list.data, branch]);
  if (branch === undefined) return null;
  const name = branch ?? 'detached HEAD';
  return (
    <>
      <button
        type="button"
        className="chip ag-chipbtn"
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        title={`On ${name} · show branches`}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
        data-testid="session-branch"
      >
        <Icon name="branch" size="s" />
        <span className="ell ag-branch">{name}</span>
      </button>
      {anchor && (
        <PortalPopover
          anchor={anchor}
          width={280}
          align="right"
          onClose={() => setAnchor(null)}
          testId="session-branches"
        >
          <div className="t3 xs ag-branch-hint">Read-only · ask the agent to switch branches</div>
          <div className="sep" />
          <div className="scroll ag-branch-list">
            {list.data === undefined && (
              <div className="it t3">{list.error ? list.error.message : 'Loading…'}</div>
            )}
            {list.data !== undefined && rows.length === 0 && <div className="it t3">No local branches</div>}
            {rows.map((r) => (
              <div
                key={r.name}
                className={`it${r.current ? ' on' : ''}`}
                aria-current={r.current || undefined}
              >
                <Icon name={r.current ? 'check' : r.inWorktree ? 'wt' : 'branch'} size="s" />
                <span className="ell">{r.current ? <b>{r.name}</b> : r.name}</span>
                <span className="sp" />
                {r.current && <span className="t2 xs">this session</span>}
                {r.inWorktree && <span className="t3 xs">worktree</span>}
              </div>
            ))}
          </div>
        </PortalPopover>
      )}
    </>
  );
}
