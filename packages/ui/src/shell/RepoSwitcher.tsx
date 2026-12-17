import { useState } from 'react';
import { useAction } from '../api/action.ts';
import { useRpc } from '../api/hooks.ts';
import { Icon } from '../design/Icon.tsx';
import { Popover } from '../design/Popover.tsx';
import { useOpenRepository } from '../domains/git/open.ts';
import { WorktreeSection } from '../features/worktrees/WorktreeSection.tsx';
import { useApp } from '../state/app.tsx';
import { listedRepos } from '../state/repoLabel.ts';

/** "feat/tide-chart ↑2 ↓1 · 4 changed", "dev · clean": that repository's own Git status; the path while it cannot be read. */
function RepoStatus({ repoId, path, folder }: { repoId: string; path: string; folder: boolean }) {
  const st = useRpc('git.status', folder ? null : { repoId, peek: true });
  const s = st.data;
  if (folder) {
    return <span className="t2 xs">folder</span>;
  }
  if (!s) {
    return (
      <span className="t2 mono xs ell" style={{ maxWidth: 200 }}>
        {st.loading ? '' : path}
      </span>
    );
  }
  const n = s.entries.length;
  const sync = [s.branch.ahead ? `↑${s.branch.ahead}` : '', s.branch.behind ? `↓${s.branch.behind}` : '']
    .filter(Boolean)
    .join(' ');
  return (
    <span className="t2 mono xs ell" style={{ maxWidth: 220 }} title={path} data-testid="repo-status">
      {[s.branch.branch ?? 'detached', sync].filter(Boolean).join(' ')} · {n === 0 ? 'clean' : `${n} changed`}
    </span>
  );
}

/** sh-switcher: repositories with status, plus the current repo's worktrees (W4: features/worktrees). */
export function RepoSwitcher({ onClose }: { onClose: () => void }) {
  const { api, repo, setRepo, repos, labelOf } = useApp();
  const [q, setQ] = useState('');
  const { openFolder, available } = useOpenRepository(onClose);

  const [select] = useAction(async (repoId: string) => {
    setRepo(await api.call('repo.get', { repoId }));
    onClose();
  });

  const needle = q.trim().toLowerCase();
  const items = listedRepos(repos).filter(
    (r) => labelOf(r).toLowerCase().includes(needle) || r.name.toLowerCase().includes(needle),
  );
  return (
    <Popover width={400} testId="repo-switcher">
      <div className="in" style={{ margin: '2px 2px var(--s1)' }}>
        <Icon name="search" size="s" />
        <input
          key="filter"
          // biome-ignore lint/a11y/noAutofocus: opening the switcher is a request to type a repository name
          autoFocus
          placeholder="Switch repository…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && items[0]) void select(items[0].id);
          }}
        />
      </div>
      {items.length === 0 && <div className="it t3">No repositories yet</div>}
      {items.map((r) => (
        <button
          type="button"
          key={r.id}
          className={`it${repo?.id === r.id ? ' on' : ''}`}
          onClick={() => select(r.id)}
        >
          <Icon name={r.kind === 'folder' ? 'folder' : 'branch'} size="s" />
          {repo?.id === r.id ? <b>{labelOf(r)}</b> : labelOf(r)}
          <span className="sp" />
          <RepoStatus repoId={r.id} path={r.path} folder={r.kind === 'folder'} />
        </button>
      ))}
      {available && (
        <button type="button" className="it t2" onClick={openFolder}>
          <Icon name="plus" size="s" />
          Open folder or repository…
        </button>
      )}
      {repo && repo.kind === 'repo' && <WorktreeSection repo={repo} onClose={onClose} />}
    </Popover>
  );
}
