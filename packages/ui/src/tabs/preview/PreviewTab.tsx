// biome-ignore-all lint/a11y/useSemanticElements: rows hold nested content, they are not native buttons
import type { PreviewItem } from '@aieditor/shared';
import { Activity, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { IconButton, Segmented } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { FileIcon } from '../../design/FileIcon.tsx';
import { useHandover } from '../../design/hooks/useHandover.ts';
import { Icon } from '../../design/Icon.tsx';
import { Empty } from '../../design/layout.tsx';
import { reducedMotion, settle } from '../../design/motion.ts';
import { Pane, Panes } from '../../design/Pane.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { PaneGrip, useSplitPane } from '../../design/SplitPane.tsx';
import { FileTree, indent, onTreeKeys, sendTreeCmd } from '../../domains/git/FileTree.tsx';
import { useApp } from '../../state/app.tsx';
import {
  locateStep,
  onPreviewRequest,
  type PreviewTicket,
  pendingPreview,
  replacePreview,
  repoRelative,
  takePreview,
} from '../../state/previewLink.ts';
import { navigate, returnTransform, type Source, type View, viewKey, waitsBehind } from './navigation.ts';
import './preview.css';
import { baseName } from '../../domains/git/logic.ts';
import { DevServerPane } from '../../domains/preview/DevServerPane.tsx';
import { useDevServers, usePreviewFiles } from '../../domains/preview/data.ts';
import { FileViewer } from '../../domains/preview/FileViewer.tsx';
import { type OpenServer, PreviewDock } from '../../domains/preview/workspace.ts';
import { useSessions } from '../../domains/sessions/data.ts';
import { OutputsFeed } from './OutputsFeed.tsx';

/** Preview tab: file list + agent outputs feed + viewers + dev server (W6). */
export function PreviewTab() {
  const { api, repo, setPreviewRepo, toast, setTab } = useApp();
  const dock = useContext(PreviewDock);
  const split = dock?.split;
  const list = usePreviewFiles(split ? undefined : repo?.id);
  const states = useDevServers(repo?.id);
  const [view, setView] = useState<View>({ t: 'outputs' });
  const { shown, ready } = useHandover(view, viewKey(view), waitsBehind(view));
  // The page on screen, and the file loading behind it.
  const pages = shown === view ? [view] : [shown, view];
  const [source, setSource] = useState<Source>('outputs');
  const [collapsed, collapse] = useState(false);
  const pane = useSplitPane(270, 238, 440);
  const [serverList, setServerList] = useState<HTMLDivElement | null>(null);
  const workspace = useRef<HTMLElement | null>(null);
  const returning = useRef<string | null>(null);
  const [find, setFind] = useState('');
  const { list: sessions } = useSessions();
  const titles = useMemo(() => new Map(sessions.map((s) => [s.id, s.title])), [sessions]);
  const items = list.data;
  // A `preview:` link from the chat: select that file once the list has it.
  const [ticket, setTicket] = useState(pendingPreview);
  useEffect(() => {
    // A link clicked while this tab was hidden (its listener was off) is still waiting: read it now.
    setTicket(pendingPreview());
    return onPreviewRequest(() => setTicket(pendingPreview()));
  }, []);
  const accepted = useRef<OpenServer>(undefined);
  const [serverRequest, requestServer] = useState<OpenServer>();
  useLayoutEffect(() => {
    const request = dock?.request;
    if (!request || request === accepted.current || request.repoId !== repo?.id) return;
    accepted.current = request;
    if (pendingPreview()) return;
    setTicket(null);
    setSource('dev');
    setView({ t: 'dev' });
    requestServer(request);
  }, [dock?.request, repo?.id]);
  const located = useRef<PreviewTicket | null>(null);
  useEffect(() => {
    if (!ticket || !repo || pendingPreview() !== ticket) return;
    const { target: asked, origin } = ticket;
    let waitingFor = ticket;
    if (typeof asked !== 'string') {
      if (asked.repoId === repo.id) {
        located.current = null;
        setSource('files');
        setView({ t: 'file', item: asked, origin });
        takePreview(ticket);
        setTicket(null);
      }
      return;
    }
    const done = (hit: PreviewItem | undefined, msg?: string) => {
      if (takePreview(waitingFor) === null) return;
      located.current = null;
      setTicket(null);
      if (hit) {
        setSource('files');
        setView({ t: 'file', item: hit, origin });
      } else if (msg) toast(msg, 'error');
    };
    const want = repoRelative(asked, repo.path);
    const hit = list.data?.find((i) => i.repoId === repo.id && i.path === want);
    if (hit) return done(hit);
    if (located.current === ticket) return; // looked up here already / a switch is in flight
    located.current = ticket;
    // Explicit links can point at source files or files beyond the sidebar scan limit.
    const resolve = async () => {
      const exact = async (target: string) => {
        const items = await api.call('preview.list', { repoId: repo.id, target });
        return items.find((item) => item.path === target);
      };
      const direct = await exact(want);
      if (pendingPreview() !== ticket) return;
      if (direct) return done(direct);
      const found = await api.call('preview.locate', { repoId: repo.id, path: want });
      if (pendingPreview() !== ticket) return;
      const step = locateStep(found, repo.id);
      if (!found || step.do === 'missing') return done(undefined, `Couldn’t find ${want}`);
      if (step.do === 'here') {
        const relative = repoRelative(found.abs, repo.path);
        const item = relative === want ? undefined : await exact(relative);
        done(item, `Couldn’t preview ${want}`);
        return;
      }
      const redirect = replacePreview(found.abs, ticket);
      if (!redirect) return;
      waitingFor = redirect;
      setTicket(redirect);
      located.current = redirect;
      const r =
        step.do === 'switch-known'
          ? await api.call('repo.get', { repoId: step.repoId })
          : await api.call('repo.open', { path: step.folder });
      if (pendingPreview() !== redirect) return;
      if (r.id === repo.id) return done(undefined, `Couldn’t preview ${want}`);
      setPreviewRepo(r);
    };
    void resolve().catch((error: Error) => {
      done(undefined, error.message);
    });
  }, [ticket, list.data, repo, api, setPreviewRepo, toast]);
  const outputs = useMemo(
    () => (items ?? []).filter((i) => i.origin === 'agent-output').sort((a, b) => b.mtimeMs - a.mtimeMs),
    [items],
  );
  const files = useMemo(
    () => (items ?? []).filter((i) => !find || i.path.toLowerCase().includes(find.toLowerCase())),
    [items, find],
  );
  const running = states.data?.some((s) => s.status === 'running') ?? false;
  const crashed = states.data?.some((s) => s.status === 'crashed') ?? false;
  const tone = running
    ? 'run'
    : states.data?.some((s) => s.status === 'starting')
      ? 'wait'
      : crashed
        ? 'err'
        : 'done';

  const linked = view.t === 'file' && !view.output && view.origin !== undefined;
  const rail = collapsed || linked;
  // Once the user navigates locally, an outstanding cross-checkout lookup must not win.
  const select = (next: Source) => {
    takePreview();
    setTicket(null);
    requestServer(undefined);
    setSource(next);
    collapse(false);
    setView((current) => navigate(current, next));
  };
  const open = (item: PreviewItem, output = false, card?: HTMLElement) => {
    takePreview();
    setTicket(null);
    if (output) setSource('outputs');
    setView({ t: 'file', item, output, origin: card?.getBoundingClientRect() });
  };
  const back = () => {
    // The page on screen: another file may be loading behind it.
    if (shown.t !== 'file' || !shown.output) return;
    returning.current = shown.item.id;
    takePreview();
    setTicket(null);
    setSource('outputs');
    setView({ t: 'outputs' });
  };
  useLayoutEffect(() => {
    const id = returning.current;
    returning.current = null;
    if (id === null || view.t !== 'outputs') return;
    const feed = workspace.current?.querySelector<HTMLElement>('.pv-feed');
    const card = Array.from(feed?.querySelectorAll<HTMLButtonElement>('[data-output-id]') ?? []).find(
      (b) => b.dataset.outputId === id,
    );
    if (!feed || !card) {
      feed?.focus();
      return;
    }
    card.scrollIntoView({ block: 'nearest' });
    card.focus({ preventScroll: true });
    const transform = returnTransform(feed.getBoundingClientRect(), card.getBoundingClientRect());
    if (!transform || reducedMotion() || !card.animate) return;
    const motion = card.animate(
      [
        { transform, opacity: 0.35, transformOrigin: 'top left' },
        { transform: 'none', opacity: 1, transformOrigin: 'top left' },
      ],
      { duration: 320, easing: settle },
    );
    return () => motion.cancel();
  }, [view]);

  if (!repo)
    return (
      <Pane className="grow" data-testid="preview-tab">
        <Empty tone="t2">Open a repository to preview its files.</Empty>
      </Pane>
    );

  return (
    <Panes
      className="pv-workspace grow"
      data-split={split || undefined}
      ref={pane.host}
      data-dragging={pane.dragging || undefined}
    >
      {split ? null : linked && view.t === 'file' ? (
        <Pane
          as="aside"
          className={view.origin ? 'pv-rail pointer-open' : 'pv-rail'}
          data-testid="preview-tab"
        >
          <IconButton icon="cl" label="Return to Agent" ghost onClick={() => setTab('agent')} />
          <IconButton
            icon="folder"
            label="Show files"
            ghost
            onClick={() => {
              collapse(false);
              setView({ t: 'file', item: view.item });
            }}
          />
        </Pane>
      ) : (
        <Pane
          as="aside"
          className={rail ? 'pv-rail' : 'side pv-sources'}
          data-testid="preview-tab"
          style={{ width: rail ? 46 : pane.size }}
        >
          {rail ? (
            <>
              <IconButton icon="cr" label="Show sidebar" ghost onClick={() => collapse(false)} />
              <IconButton icon="agent" label="Outputs" ghost onClick={() => select('outputs')} />
              <IconButton icon="folder" label="Files" ghost onClick={() => select('files')} />
              <IconButton icon="globe" label="Dev server" ghost onClick={() => select('dev')} />
              <Dot tone={tone} />
            </>
          ) : (
            <>
              <Segmented<Source>
                className="pv-nav"
                ariaLabel="Preview source"
                value={source}
                onChange={select}
                options={[
                  {
                    value: 'outputs',
                    label: (
                      <>
                        Outputs{' '}
                        <span className="badge ac">
                          <RollingNumber value={outputs.length} />
                        </span>
                      </>
                    ),
                    testid: 'nav-outputs',
                  },
                  { value: 'files', label: 'Files', testid: 'nav-files' },
                  {
                    value: 'dev',
                    label: (
                      <>
                        Dev <Dot tone={tone} />
                      </>
                    ),
                    testid: 'nav-dev',
                  },
                ]}
              />
              {source === 'files' && (
                <label className="in pv-find-file">
                  <Icon name="search" size="s" />
                  <input
                    value={find}
                    onChange={(e) => setFind(e.target.value)}
                    placeholder="Find a file…"
                    className="bare grow"
                  />
                </label>
              )}
              <div className="fill pv-scroll list pv-source-list" key={source}>
                {source !== 'dev' && list.loading && !items && (
                  <div className="t3 xs pv-list-note">Loading files…</div>
                )}
                {source !== 'dev' && list.error && (
                  <button type="button" className="btn sm" onClick={list.reload}>
                    Retry loading files
                  </button>
                )}
                {source === 'dev' ? (
                  <div ref={setServerList} />
                ) : source === 'outputs' ? (
                  <>
                    {outputs.map((i) => (
                      <button
                        type="button"
                        className={`frow${view.t === 'file' && view.item.id === i.id ? ' on' : ''}`}
                        key={i.id}
                        title={i.path}
                        onClick={() => open(i, true)}
                      >
                        <FileIcon kind={i.kind} path={i.path} />
                        <span className="nm">{baseName(i.path)}</span>
                      </button>
                    ))}
                    {!list.loading && !outputs.length && (
                      <p className="t3 sm pv-list-note">No agent outputs yet.</p>
                    )}
                  </>
                ) : (
                  <div onKeyDown={(e) => onTreeKeys(e, { follow: true })} role="presentation">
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
                          onClick={() => open(i)}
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
                )}
              </div>
              <div className="row pv-source-footer">
                {source === 'files' && (
                  <>
                    <button
                      type="button"
                      className="btn sm ghost"
                      disabled={!!find}
                      onClick={() => sendTreeCmd('collapse')}
                    >
                      Collapse all
                    </button>
                    <button
                      type="button"
                      className="btn sm ghost"
                      disabled={!!find}
                      onClick={() => sendTreeCmd('expand')}
                    >
                      Expand all
                    </button>
                  </>
                )}
                <span className="sp" />
                <IconButton icon="cl" label="Hide sidebar" size="s" ghost onClick={() => collapse(true)} />
              </div>
            </>
          )}
        </Pane>
      )}
      {!split && !rail && <PaneGrip pane={pane} label="Resize preview sidebar" />}
      {/* One pane for whatever the tab shows: opening a file replaces its content, never the surface. */}
      <Pane className="grow rel" ref={workspace}>
        {pages.some((p) => p.t === 'outputs' || (p.t === 'file' && p.output)) && (
          <Activity mode={shown.t === 'outputs' ? 'visible' : 'hidden'}>
            <OutputsFeed
              items={outputs}
              loading={list.loading && !items}
              sessionName={(id) => titles.get(id)}
              open={(item, card) => open(item, true, card)}
            />
          </Activity>
        )}
        {shown.t === 'dev' && (
          <DevServerPane states={states} sidebar={split ? null : serverList} request={serverRequest} />
        )}
        {pages.map(
          (p) =>
            p.t === 'file' && (
              <FileViewer
                key={p.item.id}
                item={p.item}
                origin={p.origin}
                incoming={p !== shown}
                onReady={ready}
                onBack={p.output ? back : undefined}
              />
            ),
        )}
      </Pane>
    </Panes>
  );
}
