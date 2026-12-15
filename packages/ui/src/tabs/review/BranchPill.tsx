import type { BranchHead, GitBranch } from '@aieditor/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useRpc } from '../../api/hooks.ts';
import { usePopover } from '../../design/hooks/usePopover.ts';
import { Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { useBranches } from '../../domains/git/data.ts';
import { useApp } from '../../state/app.tsx';
import { SELECT_SESSION } from '../../state/reviewLink.ts';
import { aheadBehind, dirtyNote, type PickItem, pickerRows } from './branchPicker.ts';
import { GitToasts, pushToast } from './gitToast.tsx';
import { useGit } from './useGit.ts';
import { REVIEW_CMD, type ReviewCmd, relTime } from './util.ts';

const NONE: GitBranch[] = [];

/**
 * Branch pill in the top bar (cr-branch): switch to a local or remote branch, or create one from a base.
 * Says when uncommitted changes come along, and which branches a session's worktree holds. It also hosts
 * the git toast stack, so results show on every tab.
 */
export function BranchPill({ head }: { head: BranchHead | undefined }) {
  const { api, repo, setTab, toast } = useApp();
  const pop = usePopover();
  const run = useGit();
  // Loaded fresh each time the picker opens.
  const branchList = useBranches(pop.open);
  const status = useRpc('git.status', pop.open && repo ? { repoId: repo.id } : null);
  const loaded = branchList.data !== undefined;
  const branches = branchList.data ?? NONE;
  const dirtyCount = status.data?.entries.length ?? 0;
  const [q, setQ] = useState('');
  const [from, setFrom] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [deleting, setDeleting] = useState<{ b: GitBranch; unmerged: boolean } | null>(null);

  useEffect(() => {
    if (pop.open) {
      setQ('');
      setRemoteOpen(false);
      setFrom(null);
    }
  }, [pop.open]);

  // "New branch…" from the ⋯ menu or the palette.
  useEffect(() => {
    const on = (e: Event) => {
      const cmd = (e as CustomEvent<ReviewCmd>).detail;
      if (cmd === 'new-branch' || cmd === 'branch') pop.setOpen(true);
    };
    window.addEventListener(REVIEW_CMD, on);
    return () => window.removeEventListener(REVIEW_CMD, on);
  }, [pop.setOpen]);

  const needle = q.trim().toLowerCase();
  const rows = useMemo(() => pickerRows(branches, head, q), [branches, head, q]);
  const current = head?.branch ?? null;
  const base = from ?? current ?? 'HEAD';
  const unborn = loaded && !!current && !branches.some((b) => !b.remote && b.lastCommit);
  const showCreate = rows.canCreate && !unborn;
  const showRemote = rows.remote.length > 0 && (needle !== '' || remoteOpen);
  const items = useMemo<PickItem[]>(() => {
    const out: PickItem[] = [];
    for (const b of rows.local) if (!b.current) out.push({ kind: b.worktreePath ? 'wt' : 'local', b });
    if (showRemote) for (const b of rows.remote) out.push({ kind: 'remote', b });
    if (showCreate) out.push({ kind: 'create' });
    return out;
  }, [rows, showRemote, showCreate]);
  // A new filter starts at the first match, or at "create" when nothing matches; with an empty
  // query nothing is armed until an arrow key is pressed.
  useEffect(() => {
    setActive(needle ? 0 : -1);
  }, [needle]);
  const armed = Math.min(active, items.length - 1);
  const isArmed = (it: PickItem) => armed >= 0 && items[armed] === it;
  const trackArmed = (el: HTMLElement | null) => {
    armedRef.current = el;
  };
  const armedIsCreate = armed >= 0 && items[armed]?.kind === 'create';
  const armedRef = useRef<HTMLElement | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the cursor moves
  useEffect(() => {
    armedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [armed]);

  const checkout = async (name: string) => {
    pop.setOpen(false);
    await run('git.checkout', { ref: name });
  };
  const openWorktree = async (b: GitBranch) => {
    pop.setOpen(false);
    if (!repo || !b.worktreePath) return;
    const sessions = await api.call('session.list', { repoId: repo.id }).catch(() => []);
    const s = sessions.find((x) => x.worktreePath === b.worktreePath);
    if (s) {
      setTab('agent');
      window.dispatchEvent(new CustomEvent(SELECT_SESSION, { detail: s.id }));
    } else toast(`${b.name} is checked out in ${b.worktreePath}`);
  };
  const choose = (it: PickItem | undefined) => {
    if (!it) return;
    if (it.kind === 'create') void create();
    else if (it.kind === 'wt') void openWorktree(it.b);
    else void checkout(it.b.name);
  };
  // A rejected call (lost connection, daemon error) is toasted by useAction instead of escaping as unhandled.
  const [deleteBranch] = useAction((repoId: string, name: string, force: boolean) =>
    api.call('git.branch.delete', { repoId, name, force }),
  );
  const del = async (b: GitBranch, force: boolean) => {
    if (!repo) return;
    const r = await deleteBranch(repo.id, b.name, force);
    if (!r) return setDeleting(null);
    const out = `${r.stderr}\n${r.stdout}`;
    if (r.ok) {
      setDeleting(null);
      const oid = b.lastCommit?.oid;
      pushToast({
        ok: true,
        title: `Deleted ${b.name}`,
        output: oid ? `It pointed at ${oid.slice(0, 7)}.` : '',
        ...(oid
          ? {
              actions: [
                {
                  label: 'Undo',
                  icon: 'undo',
                  primary: true,
                  run: () => void run('git.branch.create', { name: b.name, from: oid, checkout: false }),
                },
              ],
            }
          : {}),
      });
      branchList.reload();
    } else if (!force && /not fully merged/i.test(out)) setDeleting({ b, unmerged: true });
    else {
      setDeleting(null);
      pushToast({ ok: false, title: `Could not delete ${b.name}`, command: r.command, output: out.trim() });
    }
  };
  const create = async () => {
    pop.setOpen(false);
    await run('git.branch.create', {
      name: q.trim(),
      from: base === 'HEAD' ? undefined : base,
      checkout: true,
    });
  };

  return (
    <>
      <div ref={pop.ref} className="rel">
        <button
          type="button"
          className="pill ghost mono desk"
          onClick={pop.toggle}
          data-testid="branch-pill"
          title="Switch or create a branch"
        >
          <Icon name="branch" size="s" />
          <span className="ell bp-head">{head?.branch ?? `detached ${head?.oid?.slice(0, 7) ?? ''}`}</span>
          {head && (head.ahead > 0 || head.behind > 0) && (
            <span className="t3">
              ↑<RollingNumber key={`a:${head.branch}`} value={head.ahead} /> ↓
              <RollingNumber key={`b:${head.branch}`} value={head.behind} />
            </span>
          )}
        </button>
        {pop.open && (
          <div className="pop bp" data-testid="branch-picker">
            <label className="bp-in">
              <Icon name="search" size="s" />
              <input
                // biome-ignore lint/a11y/noAutofocus: the picker was opened by an explicit click or command
                autoFocus
                data-testid="branch-filter"
                placeholder="Switch branch or create one…"
                aria-label="Switch branch or create one"
                autoComplete="off"
                spellCheck={false}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    const n = items.length;
                    if (n > 0)
                      setActive((i) => (e.key === 'ArrowDown' ? (i + 1) % n : i <= 0 ? n - 1 : i - 1));
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    choose(items[armed]);
                  }
                }}
              />
            </label>
            <div className="bp-list">
              {rows.local.map((b) => {
                const it = items.find((x) => x.kind !== 'create' && x.b === b);
                const on = !!it && isArmed(it);
                const ab = aheadBehind(b);
                return (
                  <div key={b.name} className="brow">
                    <button
                      type="button"
                      ref={on ? trackArmed : undefined}
                      className={`it bp-row${b.current ? ' on' : ''}${on ? ' kb' : ''}`}
                      onClick={() => (b.current ? pop.setOpen(false) : choose(it))}
                      data-testid="branch-item"
                      aria-current={b.current ? 'true' : undefined}
                      title={b.worktreePath ? `Checked out in ${b.worktreePath}` : undefined}
                    >
                      <span className="bp-ic">
                        {b.current ? (
                          <Icon name="check" size="s" />
                        ) : b.worktreePath ? (
                          <Icon name="wt" size="s" />
                        ) : null}
                      </span>
                      <span className="bp-name ell">{b.name}</span>
                      <span className="sp" />
                      {b.worktreePath ? (
                        <span className="bp-meta">worktree</span>
                      ) : (
                        <span className="bp-meta">
                          {ab && <span>{ab}</span>}
                          {b.lastCommit && <span>{relTime(b.lastCommit.date)}</span>}
                        </span>
                      )}
                    </button>
                    {!b.current && !b.worktreePath && (
                      <button
                        type="button"
                        className="btn icon sm ghost hov"
                        title={`Delete ${b.name}…`}
                        aria-label={`Delete branch ${b.name}`}
                        data-testid="branch-delete"
                        onClick={() => setDeleting({ b, unmerged: false })}
                      >
                        <Icon name="trash" size="s" />
                      </button>
                    )}
                  </div>
                );
              })}
              {loaded && rows.local.length === 0 && !showRemote && !showCreate && (
                <div className="bp-empty">{needle ? 'No branch matches' : 'No branches yet'}</div>
              )}
              {unborn && !needle && (
                <div className="bp-empty">No commits yet — your first commit creates {current}</div>
              )}
              {rows.remote.length > 0 && (
                <button
                  type="button"
                  className="bp-group"
                  aria-expanded={showRemote}
                  disabled={needle !== ''}
                  onClick={() => setRemoteOpen((o) => !o)}
                >
                  <span className={`bp-caret${showRemote ? ' open' : ''}`}>›</span>
                  Remote
                  <span className="bp-meta">{rows.remote.length}</span>
                </button>
              )}
              {showRemote &&
                rows.remote.map((b) => {
                  const it = items.find((x) => x.kind === 'remote' && x.b === b);
                  const on = !!it && isArmed(it);
                  return (
                    <button
                      type="button"
                      key={b.name}
                      ref={on ? trackArmed : undefined}
                      className={`it bp-row${on ? ' kb' : ''}`}
                      onClick={() => choose(it)}
                      data-testid="branch-item-remote"
                      title={`Creates a local branch tracking ${b.name}`}
                    >
                      <span className="bp-ic" />
                      <span className="bp-name ell">{b.name}</span>
                      <span className="sp" />
                      <span className="bp-meta">{b.lastCommit ? relTime(b.lastCommit.date) : ''}</span>
                    </button>
                  );
                })}
              {showCreate && (
                <div
                  className={`bp-create${armedIsCreate ? ' kb' : ''}`}
                  ref={armedIsCreate ? trackArmed : undefined}
                >
                  <button
                    type="button"
                    className="it bp-row"
                    onClick={() => void create()}
                    data-testid="branch-create"
                  >
                    <span className="bp-ic">
                      <Icon name="plus" size="s" />
                    </span>
                    <span className="bp-name ell">
                      Create branch <b>‘{q.trim()}’</b>
                    </span>
                  </button>
                  <div className="bp-sub">
                    from
                    <select
                      className="bp-from"
                      value={base}
                      onChange={(e) => setFrom(e.target.value)}
                      aria-label="Base branch"
                      data-testid="branch-from"
                    >
                      {current && <option value={current}>{current}</option>}
                      {branches
                        .filter((b) => b.name !== current)
                        .map((b) => (
                          <option key={b.name} value={b.name}>
                            {b.name}
                          </option>
                        ))}
                    </select>
                  </div>
                  {dirtyNote(dirtyCount) && <div className="bp-note">{dirtyNote(dirtyCount)}</div>}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      {deleting && (
        <Modal
          title={deleting.unmerged ? 'Delete an unmerged branch?' : `Delete ${deleting.b.name}?`}
          glyph="trash"
          danger
          size="s"
          onClose={() => setDeleting(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setDeleting(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn danger fillb"
                data-testid="branch-delete-confirm"
                onClick={() => void del(deleting.b, deleting.unmerged)}
              >
                {deleting.unmerged ? 'Delete anyway' : 'Delete branch'}
              </button>
            </>
          }
        >
          <div className="mono sm">{deleting.b.name}</div>
          <div className="t2 sm">
            {deleting.unmerged
              ? `It has commits that are not in any other branch${deleting.b.lastCommit ? ` (latest: “${deleting.b.lastCommit.subject}”)` : ''}. They stay reachable only by their hash.`
              : 'Only the branch name goes away; its commits stay if another branch has them.'}
            {deleting.b.lastCommit && ' Undo is offered right after.'}
          </div>
        </Modal>
      )}
      <GitToasts />
    </>
  );
}
