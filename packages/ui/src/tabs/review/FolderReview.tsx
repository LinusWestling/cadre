import type { GitStatus, RepoChild, RepoInfo } from '@aieditor/shared';
import { APP_NAME } from '@aieditor/shared';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useEvent, useRpc } from '../../api/hooks.ts';
import { latest } from '../../api/latest.ts';
import { IconButton } from '../../design/controls.tsx';
import { usePref } from '../../design/hooks/usePref.ts';
import { Pane } from '../../design/Pane.tsx';
import { RepoOverride, useApp } from '../../state/app.tsx';
import { repoLabel } from '../../state/repoLabel.ts';
import { ReviewTab } from './ReviewTab.tsx';

const pickKey = (folderId: string) => `${APP_NAME}.folderReview.${folderId}`;

/** Which repository to review: the one chosen last in this folder if it is still there, else the first (changed ones come first). */
export function pickChild(kids: RepoChild[], wanted: string | null): RepoChild | undefined {
  return kids.find((k) => k.id === wanted) ?? kids[0];
}

/** "12 changed" / "clean". */
export const changedText = (n: number) => (n === 0 ? 'clean' : `${n} changed`);

function Picker({
  kids,
  labelOf,
  selected,
  onPick,
  onRefresh,
  busy,
}: {
  kids: RepoChild[];
  labelOf: (k: RepoChild) => string;
  selected: string | undefined;
  onPick: (id: string) => void;
  onRefresh: () => void;
  busy: boolean;
}) {
  return (
    <div className="fr-pick" data-testid="folder-picker">
      <div className="fr-h">
        <span className="t3 sm">
          {kids.length} {kids.length === 1 ? 'repository' : 'repositories'}
        </span>
        <span className="sp" />
        <IconButton
          icon="refresh"
          label="Rescan folder"
          title="Look for repositories again"
          size="s"
          ghost
          disabled={busy}
          onClick={onRefresh}
          data-testid="folder-rescan"
        />
      </div>
      {kids.length > 0 && (
        <div className="fr-list" role="listbox" aria-label="Repositories">
          {kids.map((k) => (
            <button
              type="button"
              role="option"
              aria-selected={k.id === selected}
              key={k.id}
              className={`fr-it${k.id === selected ? ' on' : ''}`}
              title={k.branch ? `${k.path} · ${k.branch}` : k.path}
              onClick={() => onPick(k.id)}
              data-testid="folder-repo"
            >
              <span className="n">{labelOf(k)}</span>
              <span className={`c${k.changed > 0 ? ' ch' : ''}`}>{changedText(k.changed)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Code review for a folder workspace (not a git repository): pick one of the repositories inside, then the usual
 * review tab shows that repository. The app's active workspace stays the folder.
 */
export function FolderReview() {
  const { api, repo } = useApp();
  const folderId = repo?.id;
  const [kids, setKids] = useState<RepoChild[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [wanted, setWanted] = usePref(pickKey(folderId ?? '-'), '');
  // Only the newest scan sets the list and clears `scanning`: a scan of the previous folder must not land here.
  const [scans] = useState(latest);
  const load = useCallback(
    (refresh = false) => {
      if (!folderId) return;
      const live = scans.begin();
      setScanning(true);
      api
        .call('repo.children', { repoId: folderId, refresh })
        .then((k) => live() && setKids(k))
        .catch(() => live() && setKids((k) => k ?? []))
        .finally(() => live() && setScanning(false));
    },
    [api, folderId, scans],
  );
  // Scan on open, then keep the counts fresh: on changes in the repositories shown and every few seconds.
  const scanned = useRef<string | undefined>(undefined);
  useEffect(() => {
    // Only a different folder starts empty: on return to this tab the list (and the open review) stays.
    if (scanned.current !== folderId) setKids(null);
    scanned.current = folderId;
    load();
    const t = setInterval(() => load(), 10_000);
    return () => {
      clearInterval(t);
      scans.cancel();
    };
  }, [load, scans, folderId]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const soon = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => load(), 600);
  }, [load]);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEvent('git.changed', (s) => kids?.some((k) => k.id === s.repoId) && soon());
  useEvent('fs.changed', (e) => kids?.some((k) => k.id === e.repoId) && soon());

  const child = kids ? pickChild(kids, wanted || null) : undefined;
  const picker = kids && (
    <Picker
      kids={kids}
      labelOf={(k) => repoLabel(k, kids)}
      selected={child?.id}
      onPick={setWanted}
      onRefresh={() => load(true)}
      busy={scanning}
    />
  );

  if (!kids) return <Pane as="div" className="grow" data-testid="folder-review-loading" />;
  if (!child) {
    return (
      <Pane className="grow" data-testid="folder-review-empty">
        <div className="fr-empty">
          <div className="t2">No git repositories in this folder</div>
          <div className="t3 sm">
            Code review looks up to three levels down (skipping node_modules and hidden folders). Start a
            session here and ask the agent to run <code>git init</code>, or open a repository.
          </div>
          <button type="button" className="btn sm" onClick={() => load(true)} disabled={scanning}>
            Look again
          </button>
        </div>
      </Pane>
    );
  }
  return <ChildReview key={child.id} childId={child.id} picker={picker} />;
}

/** The review tab for one repository inside the folder. */
function ChildReview({ childId, picker }: { childId: string; picker: ReactNode }) {
  const info = useRpc('repo.get', { repoId: childId });
  const statusRpc = useRpc('git.status', { repoId: childId });
  const [status, setStatus] = useState<GitStatus | undefined>();
  useEffect(() => setStatus(statusRpc.data), [statusRpc.data]);
  useEvent('git.changed', (s) => s.repoId === childId && setStatus(s));
  const repo: RepoInfo | undefined = info.data;
  if (!repo) return <Pane as="div" className="grow" />;
  return (
    <RepoOverride repo={repo}>
      <ReviewTab status={status} error={statusRpc.error} reload={statusRpc.reload} picker={picker} />
    </RepoOverride>
  );
}
