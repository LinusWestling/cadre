import type { TerminalInfo } from '@aieditor/shared';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { IconButton } from '../../design/controls.tsx';
import { useDragResize } from '../../design/hooks/useDragResize.ts';
import { useFocusReturn } from '../../design/hooks/useFocusReturn.ts';
import { readPref, writePref } from '../../design/hooks/usePref.ts';
import { Icon } from '../../design/Icon.tsx';
import { Empty } from '../../design/layout.tsx';
import { reducedMotion } from '../../design/motion.ts';
import { Pane, Panes } from '../../design/Pane.tsx';
import { Menu } from '../../design/Popover.tsx';
import { useWorktrees } from '../../domains/git/worktrees.ts';
import { useDrawerShells } from '../../domains/terminal/data.ts';
import { useApp } from '../../state/app.tsx';
import type { TerminalRunDetail } from '../../state/terminalLink.ts';
import { releaseAfterClose } from './drawer.ts';
import './terminal.css';
import { openShell as openPty } from '../../domains/terminal/logic.ts';
import { measureGrid, XtermView } from '../../domains/terminal/XtermView.tsx';

/**
 * Terminal drawer (D15, sh-terminal): slides up under any tab, one shell per repo or worktree,
 * ⌃` toggles it. Desktop only: the daemon refuses `terminal.*` for device clients.
 */

/* Open/closed state shared by the top-bar button and the drawer (mounted in different places). */
let drawerOpen = false;
const subs = new Set<() => void>();
const drawer = {
  get: () => drawerOpen,
  set(v: boolean) {
    drawerOpen = v;
    for (const s of subs) s();
  },
  subscribe(fn: () => void) {
    subs.add(fn);
    return () => subs.delete(fn);
  },
};
const useDrawerOpen = () => useSyncExternalStore(drawer.subscribe, drawer.get);

export function TerminalButton() {
  const { api, repo } = useApp();
  const open = useDrawerOpen();
  if (api.role !== 'desktop') return null;
  return (
    <button
      type="button"
      className={`btn icon ghost desk${open ? ' on' : ''}`}
      title="Terminal (⌃`)"
      aria-pressed={open}
      disabled={!repo}
      data-testid="terminal-button"
      onClick={() => drawer.set(!drawer.get())}
    >
      <Icon name="term" />
    </button>
  );
}

export function TerminalDrawer() {
  const { api, repo, toast, conn } = useApp();
  const open = useDrawerOpen();
  useFocusReturn(open, '.term-drawer');
  const launchAttempt = useRef<object | undefined>(undefined);
  const [launchError, setLaunchFailure] = useState<string>();
  const [retained, retain] = useState(open);
  const desktop = api.role === 'desktop';
  const { shells, loaded, loading, error, reload } = useDrawerShells(desktop ? (repo?.id ?? null) : null);
  const { list: trees } = useWorktrees(desktop && repo?.kind === 'repo' && open ? repo.id : undefined);
  const checkouts = repo
    ? [
        { path: repo.mainPath || repo.path, label: 'main checkout' },
        ...trees.filter((w) => !w.isMain).map((w) => ({ path: w.path, label: `wt/${basename(w.path)}` })),
      ]
    : [];
  const [active, setActive] = useState<string | null>(null);
  const selectShell = useCallback((id: string) => {
    launchAttempt.current = undefined;
    setLaunchFailure(undefined);
    setActive(id);
  }, []);
  /** The "New shell" button while its checkout picker is open. */
  const [picking, setPicking] = useState<HTMLElement | null>(null);
  /** Height the user dragged to, remembered across launches (0: the CSS default). */
  const resize = useDragResize({
    initial: () => readPref(HEIGHT_KEY, 0, (raw) => Math.max(0, Number(raw) || 0)),
    clamp: clampHeight,
    onCommit: (h) => writePref(HEIGHT_KEY, h),
    direction: 'up',
    measure: (grip) => (grip.parentElement as HTMLElement).offsetHeight,
  });
  const height = resize.size || null;
  const closePick = useCallback(() => setPicking(null), []);
  /** A run request is opening its own shell: the first-open effect must not add a default one. */
  const running = useRef<object | undefined>(undefined);
  const root = useRef<HTMLDivElement>(null);
  /** The shells listed now, for requests to show one (they come from outside React). */
  const listed = useRef(shells);
  listed.current = shells;

  // ⌃` (Ctrl+backquote) toggles the drawer on every platform, like VS Code.
  useEffect(() => {
    if (!desktop) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.metaKey && !e.altKey && (e.code === 'Backquote' || e.key === '`')) {
        e.preventDefault();
        drawer.set(!drawer.get());
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [desktop]);

  /** Start a shell at the size the drawer will show it at (the open sequence itself: `openShell` in logic.ts). */
  const startShell = useCallback(
    (repoId: string, cwd?: string) =>
      openPty<TerminalInfo>(
        (method, params) => api.call(method, params),
        repoId,
        cwd,
        measureGrid(root.current?.querySelector(SLOT)),
      ),
    [api],
  );

  const openShell = useCallback(
    async (cwd?: string) => {
      if (!repo) return;
      const attempt = {};
      launchAttempt.current = attempt;
      try {
        const t = await startShell(repo.id, cwd);
        if (launchAttempt.current === attempt && t.repoId === repo.id) selectShell(t.id);
      } catch (e) {
        if (launchAttempt.current !== attempt) return;
        if (!listed.current.length) setLaunchFailure((e as Error).message);
        toast((e as Error).message, 'error');
      }
    },
    [repo, selectShell, startShell, toast],
  );

  useEffect(() => {
    const hide = () => drawer.set(false);
    const show = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      // A terminal of another project is not in this drawer's list: never open an empty pane for it.
      if (!listed.current.some((t) => t.id === id)) return;
      selectShell(id);
      drawer.set(true);
      // Docked in a scrolling dialog (agent setup), the drawer may sit below the fold.
      requestAnimationFrame(() => root.current?.scrollIntoView({ block: 'nearest' }));
    };
    window.addEventListener('app:terminal-hide', hide);
    window.addEventListener('app:terminal-show', show);
    return () => {
      window.removeEventListener('app:terminal-hide', hide);
      window.removeEventListener('app:terminal-show', show);
    };
  }, [selectShell]);

  useEffect(() => {
    if (!desktop || !repo || conn !== 'open') return;
    const onRun = (e: Event) => {
      const d = (e as CustomEvent<TerminalRunDetail>).detail;
      if (!d?.command.length || d.result) return;
      const attempt = {};
      launchAttempt.current = attempt;
      running.current = attempt;
      setLaunchFailure(undefined);
      if (d.reveal) drawer.set(true);
      d.result = api
        .call('terminal.run', {
          repoId: repo.id,
          cwd: d.cwd || undefined,
          argv: d.command,
          title: d.title,
          key: d.key,
          ...measureGrid(root.current?.querySelector(SLOT)),
        })
        .then((terminal) => {
          if (terminal.repoId === repo.id && launchAttempt.current === attempt) selectShell(terminal.id);
          return terminal;
        })
        .catch((error: Error) => {
          if (d.reveal && launchAttempt.current === attempt) setLaunchFailure(error.message);
          throw error;
        })
        .finally(() => {
          if (running.current === attempt) running.current = undefined;
        });
    };
    window.addEventListener('app:terminal-run', onRun);
    return () => window.removeEventListener('app:terminal-run', onRun);
  }, [api, repo, desktop, conn, selectShell]);

  // Only an authoritative empty list on open should create a shell. Closing the last one hides
  // the drawer. An error or a reconnect is never a request to create another shell.
  const opened = useRef(false);
  const hadShells = useRef(false);
  // Keep the frame mounted across projects. The live list is already scoped to repo.id.
  const repoId = repo?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a project change invalidates every pending selection
  useLayoutEffect(() => {
    opened.current = false;
    hadShells.current = false;
    setPicking(null);
    setActive(null);
    setLaunchFailure(undefined);
    return () => {
      launchAttempt.current = undefined;
      running.current = undefined;
    };
  }, [repoId]);
  useEffect(() => {
    if (!open) {
      opened.current = false;
      hadShells.current = false;
      setLaunchFailure(undefined);
      return;
    }
    if (!repo || !desktop || conn !== 'open' || !loaded || loading || error) return;
    if (shells.length) {
      hadShells.current = true;
      setActive((a) => (shells.some((t) => t.id === a) ? a : (shells[0]?.id ?? null)));
    } else if (!running.current && !launchError) {
      if (hadShells.current) drawer.set(false);
      else if (!opened.current) void openShell();
    }
    opened.current = true;
  }, [open, repo, desktop, conn, loaded, loading, error, shells, launchError, openShell]);

  useEffect(() => {
    if (open) {
      retain(true);
      root.current
        ?.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')
        ?.focus({ preventScroll: true });
      return;
    }
    setPicking(null);
    return releaseAfterClose(reducedMotion(), () => retain(false));
  }, [open]);

  if (!desktop || !repo || (!open && !retained)) return null;
  const current = shells.find((t) => t.id === active) ?? null;
  const labelFor = (t: TerminalInfo) => {
    const title = t.command ? t.title : null;
    if (title) return title.length > 32 ? `${title.slice(0, 31)}…` : title;
    const c = checkouts.find((x) => x.path === t.cwd);
    const base = c?.label ?? basename(t.cwd);
    const same = shells.filter((s) => s.cwd === t.cwd);
    return same.length > 1 ? `${base} · ${same.indexOf(t) + 1}` : base;
  };

  const close = (id: string) => api.call('terminal.close', { terminalId: id }).catch(() => {});

  return (
    <Panes className={`term-drawer-frame${open ? ' is-open' : ''}`} inert={!open}>
      <Panes className="term-drawer-slot">
        <Pane
          as="div"
          ref={root}
          className="drawer term-drawer"
          data-testid="terminal-drawer"
          style={height ? { height } : undefined}
        >
          {/* biome-ignore lint/a11y/useSemanticElements: a draggable splitter, not a static rule */}
          <div
            className="term-resize"
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize terminal"
            aria-valuenow={height ?? 250}
            aria-valuemin={120}
            aria-valuemax={Math.round(window.innerHeight * 0.7)}
            tabIndex={0}
            title="Drag to resize"
            {...resize.handleProps}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
              e.preventDefault();
              const el = e.currentTarget.parentElement as HTMLElement;
              const h = clampHeight(el.offsetHeight + (e.key === 'ArrowUp' ? 24 : -24));
              resize.setSize(h);
              writePref(HEIGHT_KEY, h);
            }}
          />
          <div className="ph">
            <span className="seg" role="tablist">
              {shells.map((t) => (
                <span
                  key={t.id}
                  role="tab"
                  tabIndex={0}
                  aria-selected={t.id === active}
                  title={t.command ? t.title : t.cwd}
                  className={t.id === active ? 'on' : ''}
                  onClick={() => selectShell(t.id)}
                  onKeyDown={(e) => e.key === 'Enter' && selectShell(t.id)}
                >
                  {labelFor(t)}
                  <button
                    type="button"
                    className="x"
                    title="Close this shell"
                    aria-label={`Close shell ${labelFor(t)}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      close(t.id);
                    }}
                    onKeyDown={(e) => e.stopPropagation()}
                  >
                    <Icon name="x" size="s" />
                  </button>
                </span>
              ))}
            </span>
            <IconButton
              icon="plus"
              label="New shell"
              size="s"
              ghost
              data-testid="terminal-new"
              onClick={(e) => {
                const btn = e.currentTarget;
                if (checkouts.length > 1) setPicking((p) => (p ? null : btn));
                else void openShell(current?.cwd);
              }}
            />
            {picking && (
              <Menu
                anchor={picking}
                onClose={closePick}
                items={checkouts.map((c) => ({
                  label: c.label,
                  icon: 'term',
                  run: () => void openShell(c.path),
                }))}
              />
            )}
            <span className="sp" />
            <span
              className="chip plain"
              title="Shells run on this computer. The phone app does not show them."
              data-testid="terminal-desktop-only"
            >
              <Icon name="monitor" size="s" />
              Not on phone
            </span>
            <IconButton
              icon="cd"
              label="Hide terminal"
              title="Hide terminal (⌃`)"
              size="s"
              ghost
              onClick={() => drawer.set(false)}
            />
          </div>
          {error && !current ? (
            <Empty
              action={
                <button type="button" className="btn sm" onClick={() => void reload().catch(() => {})}>
                  Try again
                </button>
              }
            >
              {error.message}
            </Empty>
          ) : launchError ? (
            <Empty>{launchError}</Empty>
          ) : current ? (
            <XtermView key={current.id} terminalId={current.id} autoFocus />
          ) : (
            <Empty>Starting a shell…</Empty>
          )}
        </Pane>
      </Panes>
    </Panes>
  );
}

const HEIGHT_KEY = 'terminal-drawer-height';
/** What fills the drawer under its header: the current shell's view, or the placeholder before the first one. */
const SLOT = ':scope > .xterm-host, :scope > .empty';
const clampHeight = (px: number) => Math.round(Math.min(Math.max(px, 120), window.innerHeight * 0.7));

function basename(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}
