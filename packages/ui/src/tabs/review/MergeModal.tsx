import { useMemo, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useRpc } from '../../api/hooks.ts';
import { Checkbox } from '../../design/controls.tsx';
import { usePopover } from '../../design/hooks/usePopover.ts';
import { Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import { Popover } from '../../design/Popover.tsx';
import { useBranches } from '../../domains/git/data.ts';
import { checkoutBusy } from '../../domains/git/mergeBack.ts';
import { useSessions } from '../../domains/sessions/data.ts';
import { useApp } from '../../state/app.tsx';
import { pushToast } from './gitToast.tsx';
import type { useGit } from './useGit.ts';

/** Pick a branch, see what a merge would do (and which files would conflict) before starting (cr-merge). */
export function MergeModal({
  current,
  run,
  onClose,
}: {
  current: string | null;
  run: ReturnType<typeof useGit>;
  onClose: () => void;
}) {
  const { api, repo } = useApp();
  const all = useBranches().data;
  const branches = useMemo(() => (all ?? []).filter((x) => x.name !== current), [all, current]);
  const [picked, setPicked] = useState<string | null>(null);
  const from = picked ?? branches.find((x) => !x.remote)?.name ?? branches[0]?.name ?? null;
  const previewRpc = useRpc('git.merge.preview', from && repo ? { repoId: repo.id, ref: from } : null);
  const preview = previewRpc.data;
  const err = previewRpc.error?.message;
  const [removeWt, setRemoveWt] = useState(true);
  const pick = usePopover();

  const chosen = branches.find((b) => b.name === from);
  const chats = useSessions();
  const kept = chosen?.worktreePath && (!chats.loaded || checkoutBusy(chosen.worktreePath, chats.list));

  const [merge, busy] = useAction(async () => {
    if (!from || !repo) return;
    const r = await run('git.merge', { ref: from });
    if (r?.ok && removeWt && !kept && chosen?.worktreePath) {
      try {
        await api.call('worktree.remove', { repoId: repo.id, path: chosen.worktreePath });
      } catch (e) {
        pushToast({
          ok: false,
          title: 'Merged, but the worktree was not removed',
          output: (e as Error).message,
        });
      }
    }
    onClose();
  });
  const canMerge = !!from && !!preview && !preview.upToDate && !busy;

  return (
    <Modal
      title={`Merge into ${current ?? 'HEAD'}`}
      glyph="merge"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={`btn pri${canMerge || busy ? '' : ' dis'}`}
            aria-busy={busy}
            disabled={!canMerge}
            onClick={() => void merge()}
            data-testid="merge-confirm"
          >
            {busy ? 'Merging…' : 'Merge'}
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="merge-from">From</label>
        <div ref={pick.ref} className="rel">
          <button
            type="button"
            id="merge-from"
            className="pill review-pill"
            onClick={pick.toggle}
            data-testid="merge-from"
          >
            <Icon name={chosen?.worktreePath ? 'wt' : 'branch'} size="s" />
            <span className="mono sm">{from ?? 'choose a branch'}</span>
            <Icon name="cd" size="s" />
          </button>
          {pick.open && (
            <Popover width={320} maxHeight={260}>
              {branches.map((b) => (
                <button
                  type="button"
                  key={b.name}
                  className={`it${b.name === from ? ' on' : ''}`}
                  onClick={() => {
                    setPicked(b.name);
                    pick.setOpen(false);
                  }}
                >
                  <Icon name={b.worktreePath ? 'wt' : 'branch'} size="s" />
                  <span className="mono sm">{b.name}</span>
                  <span className="sp" />
                  <span className="t3 xs">{b.remote ? 'remote' : b.worktreePath ? 'worktree' : ''}</span>
                </button>
              ))}
            </Popover>
          )}
        </div>
      </div>
      {err && <div className="bad-t sm">{err}</div>}
      {preview && (
        <div className="card pad stack gap-1" data-testid="merge-preview">
          {preview.upToDate ? (
            <div className="sm">
              {current} already contains {preview.ref}: nothing to merge.
            </div>
          ) : (
            <div className="sm">
              {preview.commits} commit{preview.commits === 1 ? '' : 's'} · {preview.filesChanged} file
              {preview.filesChanged === 1 ? '' : 's'} changed
              {preview.fastForward ? ' · fast-forward' : ''}
            </div>
          )}
          {preview.conflicts.length > 0 && (
            <div className="row sm warn-t">
              <Icon name="warn" size="s" />
              {preview.conflicts.length} file{preview.conflicts.length === 1 ? '' : 's'} will conflict:{' '}
              <span className="mono">
                {preview.conflicts.slice(0, 3).join(', ')}
                {preview.conflicts.length > 3 ? '…' : ''}
              </span>
            </div>
          )}
          {!preview.predicted && (
            <div className="t3 xs">
              This Git is too old to predict conflicts; Git will tell you when it stops.
            </div>
          )}
        </div>
      )}
      {kept ? (
        <div className="t3 xs">The worktree stays while an agent is using it.</div>
      ) : (
        chosen?.worktreePath && (
          <div className="row sm">
            <Checkbox on={removeWt} onChange={setRemoveWt} label="Remove the worktree after a clean merge" />
            Remove the worktree after a clean merge
          </div>
        )
      )}
      <div className="t3 xs">
        Uncommitted changes stay where they are. If they touch the same files, Git stops and tells you.
      </div>
    </Modal>
  );
}
