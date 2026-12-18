// biome-ignore-all lint/a11y/useSemanticElements: rows hold nested content, they are not native buttons
import type { PreviewItem } from '@aieditor/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Dot } from '../../design/Dot.tsx';
import { FileIcon } from '../../design/FileIcon.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Empty } from '../../design/layout.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { FileTree, indent, onTreeKeys } from '../../domains/git/FileTree.tsx';
import { useApp } from '../../state/app.tsx';
import {
  locateStep,
  onPreviewRequest,
  peekPreview,
  replacePreview,
  repoRelative,
  takePreview,
} from '../../state/previewLink.ts';
import './preview.css';
import { baseName } from '../../domains/git/logic.ts';
import { DevServerPane } from '../../domains/preview/DevServerPane.tsx';
import { useDevServers, usePreviewFiles } from '../../domains/preview/data.ts';
import { FileViewer } from '../../domains/preview/FileViewer.tsx';
import { useSessions } from '../../domains/sessions/data.ts';
import { OutputsFeed } from './OutputsFeed.tsx';

type View = { t: 'outputs' } | { t: 'dev' } | { t: 'file'; item: PreviewItem };

/** Preview tab: file list + agent outputs feed + viewers + dev server (W6). */
export function PreviewTab() {
  const { api, repo, showCheckout, toast } = useApp();
  const list = usePreviewFiles(repo?.id);
  const states = useDevServers(repo?.id);
  const [view, setView] = useState<View>({ t: 'outputs' });
  const [find, setFind] = useState('');
  const { list: sessions } = useSessions();
  const titles = useMemo(() => new Map(sessions.map((s) => [s.id, s.title])), [sessions]);
  const items = list.data;
  // A `preview:` link from the chat: select that file once the list has it.
  const [asked, setAsked] = useState(peekPreview);
  useEffect(() => {
    // A link clicked while this tab was hidden (its listener was off) is still waiting: read it now.
    setAsked((prev) => peekPreview() ?? prev);
    return onPreviewRequest(() => setAsked(peekPreview()));
  }, []);
  const reloaded = useRef<string | null>(null);
  const located = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: list.reload is stable.
  useEffect(() => {
    if (!asked || !repo || peekPreview() !== asked) return;
    if (typeof asked !== 'string') {
      if (asked.repoId === repo.id) {
        reloaded.current = null;
        located.current = null;
        setView({ t: 'file', item: asked });
        takePreview();
        setAsked(null);
      }
      return;
    }
    if (!list.data) return;
    // Still the previous repository's list (just switched): wait for this one's.
    if (list.data.some((i) => i.repoId !== repo.id)) return;
    const done = (hit: PreviewItem | undefined, msg?: string) => {
      reloaded.current = null;
      located.current = null;
      takePreview();
      setAsked(null);
      if (hit) setView({ t: 'file', item: hit });
      else if (msg) toast(msg, 'error');
    };
    const want = repoRelative(asked, repo.path);
    const hit = list.data.find((i) => i.path === want);
    if (hit) return done(hit);
    // A file the agent just wrote may not be in the (older) list yet: look once more before searching.
    if (reloaded.current !== asked) {
      reloaded.current = asked;
      list.reload();
      return;
    }
    if (located.current === `${asked}@${repo.id}`) return; // looked up here already / a switch is in flight
    located.current = `${asked}@${repo.id}`;
    let waitingFor = asked;
    // Not in this repository: ask the daemon where it lives (nested repo, another recent repo, absolute path).
    api
      .call('preview.locate', { repoId: repo.id, path: want })
      .then(async (found) => {
        if (peekPreview() !== asked) return;
        const step = locateStep(found, repo.id);
        if (!found || step.do === 'missing' || step.do === 'here')
          return done(undefined, `Not a previewable file in this repository: ${want}`);
        waitingFor = found.abs;
        replacePreview(found.abs);
        setAsked(found.abs);
        located.current = `${found.abs}@${repo.id}`;
        reloaded.current = found.abs;
        const r =
          step.do === 'switch-known'
            ? await api.call('repo.get', { repoId: step.repoId })
            : await api.call('repo.open', { path: step.folder });
        if (peekPreview() !== found.abs) return;
        if (r.id === repo.id) return done(undefined, `Not a previewable file in this repository: ${want}`);
        showCheckout(r);
      })
      .catch(() => {
        if (peekPreview() === waitingFor) done(undefined, `Not a previewable file in a repository: ${want}`);
      });
  }, [asked, list.data, repo?.path, repo?.id, api, showCheckout, toast]);
  const outputs = (items ?? [])
    .filter((i) => i.origin === 'agent-output')
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  const files = useMemo(
    () => (items ?? []).filter((i) => !find || i.path.toLowerCase().includes(find.toLowerCase())),
    [items, find],
  );
  const running = states.data?.some((s) => s.status === 'running') ?? false;
  const crashed = states.data?.some((s) => s.status === 'crashed') ?? false;

  if (!repo)
    return (
      <section className="panel grow" data-testid="preview-tab">
        <Empty tone="t2">Open a repository to preview its files.</Empty>
      </section>
    );

  return (
    <>
      <aside className="panel side" data-testid="preview-tab">
        <div className="ph">
          <label className="in grow pv-find-file">
            <Icon name="search" size="s" />
            <input
              value={find}
              onChange={(e) => setFind(e.target.value)}
              placeholder="Find a file…"
              className="bare grow"
            />
          </label>
        </div>
        <div className="fill pv-scroll">
          <div className="list" role="tree" onKeyDown={(e) => onTreeKeys(e, { follow: true })}>
            <div
              className={`frow${view.t === 'outputs' ? ' on' : ''}`}
              onClick={() => setView({ t: 'outputs' })}
              data-testid="nav-outputs"
              role="treeitem"
              tabIndex={0}
              data-tree-row
              data-tree-kind="file"
              data-tree-id="@outputs"
            >
              <Icon name="agent" size="s" />
              <b className="nm">Agent outputs</b>
              {outputs.length > 0 && (
                <span className="badge ac">
                  <RollingNumber value={outputs.length} />
                </span>
              )}
            </div>
            <div
              className={`frow${view.t === 'dev' ? ' on' : ''}`}
              onClick={() => setView({ t: 'dev' })}
              data-testid="nav-dev"
              role="treeitem"
              tabIndex={-1}
              data-tree-row
              data-tree-kind="file"
              data-tree-id="@dev"
            >
              <Icon name="globe" size="s" />
              <b className="nm">Dev server</b>
              <Dot tone={running ? 'run' : crashed ? 'err' : 'done'} />
            </div>
            {list.loading && !list.data && <div className="t3 xs pv-list-note">Loading files…</div>}
            <FileTree
              scope="preview"
              items={files}
              cls={() => ''}
              dots={false}
              keys={false}
              forceOpen={!!find}
              selectedPath={view.t === 'file' ? view.item.path : null}
              renderFile={(i, t) => (
                <div
                  className={`frow${view.t === 'file' && view.item.id === i.id ? ' on' : ''}`}
                  style={{ paddingLeft: indent(t.depth) }}
                  onClick={() => setView({ t: 'file', item: i })}
                  title={i.path}
                  data-testid="file-row"
                  role="treeitem"
                  tabIndex={t.tab ? 0 : -1}
                  aria-current={view.t === 'file' && view.item.id === i.id ? 'true' : undefined}
                  data-tree-row
                  data-tree-kind="file"
                  data-tree-id={i.path}
                  data-tree-parent={t.parent ?? undefined}
                >
                  <FileIcon kind={i.kind} path={i.path} />
                  <span className="nm">{baseName(i.path)}</span>
                </div>
              )}
            />
            {!list.loading && files.length === 0 && (
              <div className="empty t3 sm pv-list-empty">
                {find ? 'No files match.' : 'No previewable files in this repository yet.'}
              </div>
            )}
          </div>
        </div>
      </aside>
      {view.t === 'outputs' ? (
        <OutputsFeed
          items={outputs}
          sessionName={(id) => titles.get(id)}
          open={(i) => setView({ t: 'file', item: i })}
        />
      ) : view.t === 'dev' ? (
        <DevServerPane states={states} />
      ) : (
        <FileViewer key={view.item.id} item={view.item} />
      )}
    </>
  );
}
