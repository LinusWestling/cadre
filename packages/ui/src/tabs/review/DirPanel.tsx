import { useState } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { useDirectory } from '../../domains/git/data.ts';
import { useApp } from '../../state/app.tsx';
import { addIgnoreLine } from './gitignore.ts';

/**
 * Selecting an untracked directory row (`app/`): a nested Git repository gets "open it" / "ignore it";
 * a plain folder lists what is in it. There is no text diff for either.
 */
export function DirPanel({
  path,
  nestedRepo,
  onChanged,
}: {
  path: string;
  nestedRepo: boolean;
  onChanged: () => void;
}) {
  const { api, repo, setRepo, toast } = useApp();

  const [busy, setBusy] = useState(false);
  const desktop = api.role === 'desktop';
  const dir = path.replace(/\/$/, '');

  const { data: files, error } = useDirectory(nestedRepo ? undefined : repo?.id, dir);

  const openAsRepo = async () => {
    if (!repo) return;
    setBusy(true);
    try {
      setRepo(await api.call('repo.open', { path: `${repo.path.replace(/\/$/, '')}/${dir}` }));
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const ignore = async () => {
    if (!repo) return;
    setBusy(true);
    try {
      const added = await addIgnoreLine(api, repo.id, path);
      toast(added ? `Added ${path} to .gitignore` : `${path} is already in .gitignore`);
      onChanged();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  if (!nestedRepo) {
    return (
      <div className="dirpanel" data-testid="dir-panel">
        <b className="mono">{path}</b>
        <span className="t3 sm">Untracked folder</span>
        <div className="files">
          {error && <span role="alert">{error.message}</span>}
          {!error && files === undefined && <span className="t3 sm">Loading…</span>}
          {files?.length === 0 && <span className="t3 sm">Empty.</span>}
          {files?.map((f) => (
            <div key={f.path} className="mono sm row dir-entry">
              {f.type === 'dir' && <Icon name="folder" size="s" />}
              {f.name}
              {f.type === 'dir' ? '/' : ''}
            </div>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="dirpanel" data-testid="nested-repo-panel">
      <b>{path} is a separate Git repository</b>
      <span className="t3 sm">
        It has its own history, so this repository can't show its changes. Open it to review them.
      </span>
      <div className="acts">
        <button
          type="button"
          className="btn pri"
          disabled={busy || !desktop}
          title={desktop ? undefined : 'Opening a repository is only available on the desktop app'}
          onClick={openAsRepo}
          data-testid="open-nested"
        >
          Open {path} as the repository
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy || !desktop}
          title={desktop ? undefined : '.gitignore can only be edited from the desktop app'}
          onClick={ignore}
          data-testid="ignore-nested"
        >
          Add to .gitignore
        </button>
      </div>
    </div>
  );
}
