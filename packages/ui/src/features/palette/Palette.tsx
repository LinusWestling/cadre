import { APP_NAME, type GitStatus } from '@aieditor/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFocusReturn } from '../../design/hooks/useFocusReturn.ts';
import { Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import { projectOpenParams } from '../../domains/git/open.ts';
import { useApp } from '../../state/app.tsx';
import { desktop, hint } from '../../state/desktop.ts';
import { overlays, runCommand, useOverlays } from '../../state/overlays.ts';
import { fuzzy } from './fuzzy.ts';
import './palette.css';

export interface Command {
  id: string;
  icon: string;
  title: string;
  hint?: string;
  /** Matches in addition to the title. */
  keywords?: string;
  run: () => void | Promise<void>;
}

/** The ⌘K button in the top bar. */
export function PaletteButton() {
  return (
    <button
      type="button"
      className="pill ghost desk"
      title="Command palette"
      data-testid="palette-btn"
      onClick={(e) =>
        overlays.setPalette(true, e.detail ? e.currentTarget.getBoundingClientRect() : undefined)
      }
    >
      <Icon name="search" size="s" />
      <span className="kbd">{hint('K')}</span>
    </button>
  );
}

/** Global shortcuts: ⌘K / Ctrl K palette, ⌘, settings, ⌘N new session. */
export function useGlobalShortcuts(): void {
  const { setTab } = useApp();
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      if (e.key.toLowerCase() === 'k') {
        e.preventDefault();
        e.stopPropagation();
        overlays.setPalette(true);
      } else if (e.key === ',') {
        e.preventDefault();
        e.stopPropagation();
        overlays.openSettings();
      } else if (e.key.toLowerCase() === 'n' && !e.shiftKey) {
        e.preventDefault();
        overlays.closeSettings();
        setTab('agent');
        runCommand({ id: 'session.new' });
      }
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [setTab]);
}

/** Build the command list from what the daemon currently knows. Only real, runnable actions are listed. */
function useCommands(status: GitStatus | undefined): Command[] {
  const { api, repo, setRepo, setTab, theme, setTheme, toast } = useApp();
  const [extra, setExtra] = useState<{
    devs: Array<{ id: string; name: string; port: number }>;
    sessions: Array<{ id: string; title: string }>;
  }>({
    devs: [],
    sessions: [],
  });
  useEffect(() => {
    let live = true;
    if (!repo) return;
    Promise.all([
      api.call('devserver.configs', { repoId: repo.id }).catch(() => []),
      api.call('session.list', { repoId: repo.id }).catch(() => []),
    ]).then(([devs, sessions]) => live && setExtra({ devs, sessions }));
    return () => {
      live = false;
    };
  }, [api, repo]);

  return useMemo(() => {
    const out: Command[] = [];
    const go = (fn: () => Promise<unknown>, ok: string) => async () => {
      try {
        await fn();
        toast(ok);
      } catch (e) {
        toast((e as Error).message, 'error');
      }
    };
    if (repo) {
      const branch = status?.branch.branch ?? repo.head;
      const ahead = status?.branch.ahead ?? 0;
      const behind = status?.branch.behind ?? 0;
      if (repo.kind === 'repo')
        out.push(
          {
            id: 'git.push',
            icon: 'up',
            title: `Git: Push ${branch ?? ''}`.trim(),
            hint: ahead ? `${ahead} commit${ahead === 1 ? '' : 's'}` : '',
            run: go(() => api.call('git.push', { repoId: repo.id }), 'Pushed'),
          },
          {
            id: 'git.pull',
            icon: 'down',
            title: `Git: Pull${status?.branch.upstream ? ` ${status.branch.upstream}` : ''}`,
            hint: behind ? `${behind} behind` : '',
            run: go(() => api.call('git.pull', { repoId: repo.id }), 'Pulled'),
          },
          {
            id: 'git.fetch',
            icon: 'refresh',
            title: 'Git: Fetch',
            run: go(() => api.call('git.fetch', { repoId: repo.id }), 'Fetched'),
          },
          {
            id: 'git.stash',
            icon: 'stash',
            title: 'Git: Stash changes…',
            run: go(() => api.call('git.stash.push', { repoId: repo.id, includeUntracked: true }), 'Stashed'),
          },
          {
            id: 'git.merge',
            icon: 'merge',
            title: `Git: Merge a branch into ${branch ?? 'this branch'}…`,
            run: () => {
              setTab('review');
              runCommand({ id: 'git.merge' });
            },
          },
        );
      for (const d of extra.devs)
        out.push({
          id: `dev.${d.id}`,
          icon: 'play',
          title: `Preview: Start dev server “${d.name}”`,
          hint: `port ${d.port}`,
          run: async () => {
            try {
              await api.call('devserver.start', { repoId: repo.id, configId: d.id });
              setTab('preview');
            } catch (e) {
              toast((e as Error).message, 'error');
            }
          },
        });
      for (const s of extra.sessions)
        out.push({
          id: `ses.${s.id}`,
          icon: 'agent',
          title: `Session: ${s.title}`,
          run: () => {
            overlays.closeSettings();
            setTab('agent');
            runCommand({ id: 'session.select', sessionId: s.id });
          },
        });
      for (const e of (status?.entries ?? []).slice(0, 12))
        out.push({
          id: `file.${e.path}`,
          icon: 'file',
          title: `Open file: ${e.path}`,
          run: () => {
            overlays.closeSettings();
            setTab('review');
            runCommand({ id: 'file.open', path: e.path });
          },
        });
    }
    out.push(
      {
        id: 'session.new',
        icon: 'plus',
        title: 'Session: New session…',
        hint: hint('N'),
        run: () => {
          overlays.closeSettings();
          setTab('agent');
          runCommand({ id: 'session.new' });
        },
      },
      {
        id: 'tab.agent',
        icon: 'agent',
        title: 'Go to Agent',
        run: () => {
          overlays.closeSettings();
          setTab('agent');
        },
      },
      {
        id: 'tab.plan',
        icon: 'plan',
        title: 'Go to Plan',
        run: () => {
          overlays.closeSettings();
          setTab('plan');
        },
      },
      {
        id: 'tab.review',
        icon: 'commit',
        title: 'Go to Code review',
        run: () => {
          overlays.closeSettings();
          setTab('review');
        },
      },
      {
        id: 'tab.preview',
        icon: 'eye',
        title: 'Go to Preview',
        run: () => {
          overlays.closeSettings();
          setTab('preview');
        },
      },
    );
    if (api.role === 'desktop')
      out.push(
        {
          id: 'repo.open',
          icon: 'folder',
          title: 'Open repository…',
          run: async () => {
            if (desktop) {
              const p = await desktop.pickFolder();
              if (p) {
                overlays.closeSettings();
                try {
                  setRepo(await api.call('repo.open', projectOpenParams(p)));
                } catch (e) {
                  toast((e as Error).message, 'error');
                }
              }
            } else toast('Use the repository menu in the top bar to type a path');
          },
        },
        {
          id: 'remote.pair',
          icon: 'qr',
          title: 'Remote: Pair a new device…',
          keywords: 'phone qr',
          run: () => overlays.openSettings('remote'),
        },
        {
          id: 'usage',
          icon: 'gauge',
          title: 'Usage: Show every provider',
          keywords: 'limits quota tokens context cache',
          run: () => runCommand({ id: 'usage.open' }),
        },
        {
          id: 'settings',
          icon: 'gear',
          title: 'Settings',
          hint: hint(','),
          run: () => overlays.openSettings('agents'),
        },
        {
          id: 'settings.approvals',
          icon: 'shield',
          title: 'Settings: Approval modes',
          keywords: 'yolo permissions',
          run: () => overlays.openSettings('approvals'),
        },
        {
          id: 'settings.skills',
          icon: 'skill',
          title: 'Settings: Shared skills and AGENTS.md',
          run: () => overlays.openSettings('knowledge'),
        },
      );
    out.push({
      id: 'theme',
      icon: theme === 'light' ? 'moon' : 'sun',
      title: `Theme: Switch to ${theme === 'light' ? 'dark' : 'light'}`,
      keywords: 'appearance',
      run: () => setTheme(theme === 'light' ? 'dark' : 'light'),
    });
    if (desktop) {
      out.push(
        {
          id: 'update.check',
          icon: 'download',
          title: 'Check for updates',
          run: () => {
            desktop?.checkForUpdates?.();
            overlays.setUpdate(true);
          },
        },
        {
          id: 'quit',
          icon: 'power',
          title: `Quit ${APP_NAME}`,
          hint: hint('Q'),
          run: () => overlays.setQuit(true),
        },
      );
    }
    return out;
  }, [api, repo, setRepo, status, extra, setTab, theme, setTheme, toast]);
}

/** sh-palette: ⌘K. Everything is reachable without hunting through the UI. */
export function CommandPalette({ status }: { status: GitStatus | undefined }) {
  const { palette, paletteOrigin } = useOverlays();
  const commands = useCommands(status);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  const results = useMemo(() => {
    if (!q.trim()) return commands.slice(0, 9);
    return commands
      .map((c) => ({ c, s: fuzzy(q, `${c.title} ${c.keywords ?? ''}`) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 9)
      .map((x) => x.c);
  }, [q, commands]);

  useFocusReturn(palette, '[role=dialog]');
  useEffect(() => {
    if (!palette) return;
    setQ('');
    setSel(0);
    const t = setTimeout(() => input.current?.focus(), 0);
    return () => clearTimeout(t);
  }, [palette]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset the selection whenever the query changes
  useEffect(() => setSel(0), [q]);

  const close = useCallback(() => overlays.setPalette(false), []);
  const run = (c: Command | undefined) => {
    if (!c) return;
    close();
    void c.run();
  };
  if (!palette) return null;
  return (
    <Modal
      origin={paletteOrigin}
      title="Command palette"
      bare
      top
      width={620}
      onClose={close}
      testId="palette"
    >
      <div className="row pal-q">
        <Icon name="search" />
        <input
          ref={input}
          value={q}
          placeholder="Type a command…"
          aria-label="Command"
          className="bare grow"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSel((s) => Math.min(results.length - 1, s + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSel((s) => Math.max(0, s - 1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              run(results[sel]);
            }
          }}
        />
        <span className="kbd">esc</span>
      </div>
      <div className="stack pal-list">
        {results.length === 0 && <div className="it t3">No command matches “{q}”</div>}
        {results.map((c, i) => (
          <button
            type="button"
            key={c.id}
            className={`it${i === sel ? ' on' : ''}`}
            onMouseEnter={() => setSel(i)}
            onClick={() => run(c)}
            data-cmd={c.id}
          >
            <Icon name={c.icon} size="s" />
            <span>{c.title}</span>
            <span className="sp" />
            <span className="t3 xs">{c.hint}</span>
          </button>
        ))}
      </div>
      <div className="row t3 xs pal-ft">
        <span className="kbd">↑↓</span>select<span className="kbd">⏎</span>run
        <span className="sp" />
        <button type="button" className="btn ghost sm" onClick={close}>
          Close
        </button>
      </div>
    </Modal>
  );
}
