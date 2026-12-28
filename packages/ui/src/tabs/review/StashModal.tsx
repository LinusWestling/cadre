import type { GitDiffFile } from '@aieditor/shared';
import { useEffect, useRef, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useRpc } from '../../api/hooks.ts';
import { Checkbox, IconButton } from '../../design/controls.tsx';
import { Modal } from '../../design/Modal.tsx';
import { useApp } from '../../state/app.tsx';
import { ReviewDiff } from './ReviewDiff.tsx';
import type { useGit } from './useGit.ts';
import { relTime } from './util.ts';

type StashMethod = 'git.stash.push' | 'git.stash.pop' | 'git.stash.apply' | 'git.stash.drop';

/** Create (message, optional untracked), view, apply, pop and drop stashes (cr-stash). */
export function StashModal({
  changedCount,
  run,
  onClose,
}: {
  changedCount: number;
  run: ReturnType<typeof useGit>;
  onClose: () => void;
}) {
  const { repo } = useApp();
  const stashes = useRpc('git.stash.list', repo ? { repoId: repo.id } : null);
  const list = stashes.data ?? [];
  const [message, setMessage] = useState('');
  const [untracked, setUntracked] = useState(true);
  const [open, setOpen] = useState<number | null>(null);
  const diffRpc = useRpc(
    'git.diff',
    open !== null && repo ? { repoId: repo.id, commit: `stash@{${open}}` } : null,
  );
  const diff = diffRpc.error ? [] : diffRpc.data;
  const [confirmDrop, setConfirmDrop] = useState<number | null>(null);

  const [act, busy] = useAction(async (method: StashMethod, params: Record<string, unknown>) => {
    const r = await run(method, params);
    setOpen(null);
    setConfirmDrop(null);
    stashes.reload();
    if (r?.ok && method === 'git.stash.push') setMessage('');
  });

  return (
    <Modal title="Stash" onClose={onClose} width={640} closeButton>
      <div className="row">
        <label className="in grow">
          <input
            data-testid="stash-message"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Message (optional)"
            onKeyDown={(e) =>
              e.key === 'Enter' &&
              changedCount > 0 &&
              void act('git.stash.push', { message: message || undefined, includeUntracked: untracked })
            }
          />
        </label>
        <button
          type="button"
          className={`btn pri${changedCount === 0 || busy ? ' dis' : ''}`}
          disabled={changedCount === 0 || busy}
          data-testid="stash-push"
          onClick={() =>
            act('git.stash.push', { message: message || undefined, includeUntracked: untracked })
          }
        >
          Stash {changedCount} file{changedCount === 1 ? '' : 's'}
        </button>
      </div>
      <div className="row sm">
        <Checkbox on={untracked} onChange={setUntracked} label="Include untracked files" />
        Include untracked files
      </div>
      <div className="cap mt-2">Saved</div>
      {list.length === 0 && <div className="t3 sm">Nothing stashed yet.</div>}
      <div className="stack stash-list">
        {list.map((s) => (
          <div key={s.ref} className="card" data-testid="stash-row">
            <div className="row stash-row">
              <span className="mono t3 xs">{s.ref}</span>
              <span className="sm grow ell">{s.message}</span>
              <span className="t3 xs">{relTime(s.date)}</span>
              <button
                type="button"
                className="btn sm ghost"
                onClick={() => setOpen(open === s.index ? null : s.index)}
              >
                {open === s.index ? 'Hide' : 'View'}
              </button>
              <button
                type="button"
                className="btn sm ghost"
                disabled={busy}
                onClick={() => act('git.stash.apply', { index: s.index })}
              >
                Apply
              </button>
              <button
                type="button"
                className="btn sm"
                disabled={busy}
                onClick={() => act('git.stash.pop', { index: s.index })}
              >
                Pop
              </button>
              {confirmDrop === s.index ? (
                <button
                  type="button"
                  className="btn sm danger fillb"
                  disabled={busy}
                  onClick={() => act('git.stash.drop', { index: s.index })}
                >
                  Drop for good
                </button>
              ) : (
                <IconButton
                  icon="trash"
                  label="Drop…"
                  size="s"
                  ghost
                  className="danger"
                  onClick={() => setConfirmDrop(s.index)}
                />
              )}
            </div>
            {open === s.index && (
              <div className="stash-diff">
                {!diff && <div className="t3 sm stash-note">Loading…</div>}
                {diff?.length === 0 && (
                  <div className="t3 sm stash-note">No tracked changes in this stash.</div>
                )}
                {diff?.map((f) => (
                  <StashPatch key={f.path} file={f} index={s.index} />
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </Modal>
  );
}

// A stash can contain hundreds of patches. Start its two Git source reads only near the viewport.
function StashPatch({ file, index }: { file: GitDiffFile; index: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [visible, show] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (visible || !box.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) show(true);
      },
      { rootMargin: '200px' },
    );
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [visible]);
  return (
    <div ref={box}>
      <div className="mono b sm stash-row">{file.path}</div>
      <ReviewDiff
        comparison={{ stash: index }}
        active={visible}
        file={file}
        layout="uni"
        mode="none"
        handlers={{}}
      />
    </div>
  );
}
