import { APP_NAME, type RecentRepo, type RepoInfo, type ThemePref } from '@aieditor/shared';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ApiClient, type ConnState, readToken } from '../api/client.ts';
import { clampAccentHue, getAccentHue, getAccentOff, setAccentHue, setAccentOff } from './accentHue.ts';
import { type Labelled, repoLabel } from './repoLabel.ts';
import { getThemePref, setThemePref } from './theme.ts';

export type TabId = 'agent' | 'review' | 'preview';

interface AppState {
  api: ApiClient;
  conn: ConnState;
  repo: RepoInfo | null;
  /** True until the last repository has been looked up, so screens do not flash "No repository open". */
  restoring: boolean;
  setRepo: (r: RepoInfo | null) => void;
  /** Every workspace the daemon knows (most recent first), kept current. */
  repos: RecentRepo[];
  /** The one display name of a workspace (see repoLabel), disambiguated against the known workspaces. */
  labelOf: (r: Labelled) => string;
  tab: TabId;
  setTab: (t: TabId) => void;
  theme: ThemePref;
  setTheme: (t: ThemePref) => void;
  accentHue: number;
  setAccentHue: (hue: number) => void;
  /** "No accent colour": the interface stays neutral. */
  accentOff: boolean;
  setAccentOff: (off: boolean) => void;
  /** `action` adds one button to the toast (e.g. "Open chat"); pressing it also closes the toast. */
  toast: (text: string, level?: 'info' | 'error', action?: ToastAction) => void;
  toastMsg: { text: string; level: 'info' | 'error'; action?: ToastAction } | null;
}

export interface ToastAction {
  label: string;
  run: () => void;
}

const Ctx = createContext<AppState | null>(null);
const LAST_REPO = `${APP_NAME}.lastRepo`;
const LAST_TAB = `${APP_NAME}.tab`;

export function AppProvider({ children }: { children: ReactNode }) {
  const api = useMemo(() => new ApiClient(readToken()), []);
  const [conn, setConn] = useState<ConnState>(api.state);
  const [repo, setRepoState] = useState<RepoInfo | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [tab, setTabState] = useState<TabId>(() => (localStorage.getItem(LAST_TAB) as TabId) || 'agent');
  const [repos, setRepos] = useState<RecentRepo[]>([]);
  const [theme, setThemeState] = useState<ThemePref>(getThemePref);
  const [accentHue, setAccentHueState] = useState<number>(getAccentHue);
  const [accentOff, setAccentOffState] = useState<boolean>(getAccentOff);
  const [toastMsg, setToast] = useState<AppState['toastMsg']>(null);

  useEffect(() => {
    const off = api.onState(() => setConn(api.state));
    api.connect();
    // A suspended phone app gets no close event for a socket that died meanwhile.
    const wake = () => document.visibilityState !== 'hidden' && api.wake();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('pageshow', wake);
    window.addEventListener('online', wake);
    return () => {
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('pageshow', wake);
      window.removeEventListener('online', wake);
      off();
      api.close();
    };
  }, [api]);

  // The known workspaces, for the switcher and for naming repositories in the session list.
  useEffect(() => {
    if (conn !== 'open') return;
    let live = true;
    const load = () =>
      api.call('repo.recent', {}).then(
        (r) => live && setRepos(r),
        () => {},
      );
    void load();
    const off = api.on('repo.updated', () => void load());
    return () => {
      live = false;
      off();
    };
  }, [api, conn]);

  // Restore the last repo once connected.
  useEffect(() => {
    if (conn === 'unauthorized') setRestoring(false);
    if (conn !== 'open' || repo) return;
    const last = localStorage.getItem(LAST_REPO);
    api
      .call('repo.recent', {})
      .then((recent) => {
        const pick = recent.find((r) => r.id === last) ?? recent[0];
        return pick ? api.call('repo.get', { repoId: pick.id }) : null;
      })
      .then((r) => r && setRepoState(r))
      .catch(() => {})
      .finally(() => setRestoring(false));
  }, [api, conn, repo]);

  const setRepo = useCallback((r: RepoInfo | null) => {
    setRepoState(r);
    if (r) localStorage.setItem(LAST_REPO, r.id);
  }, []);
  const setTab = useCallback((t: TabId) => {
    setTabState(t);
    localStorage.setItem(LAST_TAB, t);
  }, []);
  const setTheme = useCallback((t: ThemePref) => {
    setThemePref(t);
    setThemeState(t);
  }, []);
  const changeAccentHue = useCallback((hue: number) => {
    const next = clampAccentHue(hue);
    setAccentHue(next);
    setAccentHueState(next);
  }, []);
  const changeAccentOff = useCallback((off: boolean) => {
    setAccentOff(off);
    setAccentOffState(off);
  }, []);
  const toast = useCallback((text: string, level: 'info' | 'error' = 'info', action?: ToastAction) => {
    const act = action && {
      label: action.label,
      run: () => {
        setToast(null);
        action.run();
      },
    };
    setToast({ text, level, ...(act ? { action: act } : {}) });
    // Long messages (a git error with advice) need longer than one glance; errors, and a toast with something
    // to press, stay a bit longer than news.
    const ms = Math.min(15000, Math.max(level === 'error' ? 7000 : action ? 9000 : 4500, text.length * 60));
    setTimeout(() => setToast((cur) => (cur?.text === text ? null : cur)), ms);
  }, []);

  const labelOf = useCallback((r: Labelled) => repoLabel(r, repos), [repos]);
  const value: AppState = {
    api,
    conn,
    repo,
    restoring: restoring && !repo,
    setRepo,
    repos,
    labelOf,
    tab,
    setTab,
    theme,
    setTheme,
    accentHue,
    setAccentHue: changeAccentHue,
    accentOff,
    setAccentOff: changeAccentOff,
    toast,
    toastMsg,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * Show a subtree as if another repository were the active one (the folder workspace's Code review looks at one
 * repository inside the folder) without changing the app's active workspace.
 */
export function RepoOverride({ repo, children }: { repo: RepoInfo; children: ReactNode }) {
  const v = useApp();
  return <Ctx.Provider value={{ ...v, repo }}>{children}</Ctx.Provider>;
}

/** Like useApp, but null outside the provider (shared components rendered in isolation). */
export function useAppOptional(): AppState | null {
  return useContext(Ctx);
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside AppProvider');
  return v;
}
