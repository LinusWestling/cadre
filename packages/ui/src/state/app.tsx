import { APP_NAME, type RecentRepo, type RepoInfo, type ThemePref } from '@aieditor/shared';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ApiClient, type ConnState, readToken } from '../api/client.ts';
import { watchForeground } from '../api/foreground.ts';
import { clampAccentHue, getAccentHue, getAccentOff, setAccentHue, setAccentOff } from './accentHue.ts';
import { type Checkout, followPath, samePath, showIn, viewOf } from './checkout.ts';
import { type Labelled, repoLabel } from './repoLabel.ts';
import { getThemePref, setThemePref } from './theme.ts';
import { afterExpiry, type Toast, type ToastAction, toastMs } from './toast.ts';

export type { ToastAction } from './toast.ts';

export type TabId = 'agent' | 'review' | 'preview';

interface AppState {
  api: ApiClient;
  conn: ConnState;
  repo: RepoInfo | null;
  /** True until the last repository has been looked up, so screens do not flash "No repository open". */
  restoring: boolean;
  setRepo: (r: RepoInfo | null) => void;
  /** Another checkout of `repo` that Code review and Preview show: the open chat's own, or one picked there. */
  checkout: Checkout | null;
  /** Where the open chat works (null: no chat). Code review and Preview go there with it. */
  chatPath: string | null;
  followChat: (path: string | null) => void;
  /** Point Code review at a checkout by hand; one of another repository opens that repository. */
  showCheckout: (r: RepoInfo, base?: string) => void;
  /** Every workspace the daemon knows (most recent first), kept current. To pick from, use `listedRepos`. */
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
  toastMsg: Toast | null;
}

const Ctx = createContext<AppState | null>(null);
const LAST_REPO = `${APP_NAME}.lastRepo`;
const LAST_TAB = `${APP_NAME}.tab`;

export function AppProvider({ children }: { children: ReactNode }) {
  const api = useMemo(() => new ApiClient(readToken()), []);
  const [conn, setConn] = useState<ConnState>(api.state);
  const [repo, setRepoState] = useState<RepoInfo | null>(null);
  const [checkout, setCheckout] = useState<Checkout | null>(null);
  const [chatPath, setChatPath] = useState<string | null>(null);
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
    const unwatch = watchForeground(api);
    return () => {
      unwatch();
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
    const offs = [api.on('repo.updated', () => void load()), api.on('repo.forgotten', () => void load())];
    return () => {
      live = false;
      for (const off of offs) off();
    };
  }, [api, conn]);

  // Restore the last repo once connected.
  useEffect(() => {
    if (conn === 'unauthorized') setRestoring(false);
    if (conn !== 'open' || repo) return;
    const last = localStorage.getItem(LAST_REPO);
    api
      .call('repo.recent', {})
      .then((known) => {
        const recent = known.filter((r) => !r.hidden);
        const pick = recent.find((r) => r.id === last) ?? recent[0];
        return pick ? api.call('repo.get', { repoId: pick.id }) : null;
      })
      .then((r) => r && setRepoState(r))
      .catch(() => {})
      .finally(() => setRestoring(false));
  }, [api, conn, repo]);

  const setRepo = useCallback((r: RepoInfo | null) => {
    setRepoState(r);
    setCheckout(null);
    if (r) localStorage.setItem(LAST_REPO, r.id);
  }, []);
  const followChat = useCallback(
    (path: string | null) => {
      setChatPath(path);
      setCheckout((cur) => followPath(cur, repo, path));
    },
    [repo],
  );
  const showCheckout = useCallback(
    (r: RepoInfo, base?: string) => {
      const here = showIn(repo, r, base);
      if (here) setCheckout(here.checkout);
      else setRepo(r);
    },
    [repo, setRepo],
  );
  // Look the chat's checkout up: listing the worktrees is also what makes the daemon know them by id.
  const wantPath = checkout && !checkout.info && !checkout.gone ? checkout.path : null;
  const homeId = repo?.id;
  useEffect(() => {
    if (!wantPath || !homeId || conn !== 'open') return;
    let live = true;
    const found = async (): Promise<Checkout> => {
      const w = (await api.call('worktree.list', { repoId: homeId })).find((x) => samePath(x.path, wantPath));
      if (!w?.repoId) return { path: wantPath, gone: true };
      const info = await api.call('repo.get', { repoId: w.repoId });
      return { path: wantPath, info, ...(w.baseBranch ? { base: w.baseBranch } : {}) };
    };
    found()
      .catch((): Checkout => ({ path: wantPath, gone: true }))
      .then((next) => live && setCheckout(next));
    return () => {
      live = false;
    };
  }, [api, conn, homeId, wantPath]);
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
    const shown: Toast = { text, level, ...(act ? { action: act } : {}) };
    setToast(shown);
    setTimeout(() => setToast((cur) => afterExpiry(cur, shown)), toastMs(shown));
  }, []);

  const labelOf = useCallback((r: Labelled) => repoLabel(r, repos), [repos]);
  const value: AppState = {
    api,
    conn,
    repo,
    restoring: restoring && !repo,
    setRepo,
    checkout,
    chatPath,
    followChat,
    showCheckout,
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

/** What Code review and Preview show (see `checkout.ts`). */
export function useView(): { repo: RepoInfo | null; pending: boolean } {
  const { repo, checkout } = useApp();
  return viewOf(repo, checkout);
}

/**
 * Show a subtree as if another repository were the active one (the folder workspace's Code review looks at one
 * repository inside the folder) without changing the app's active workspace.
 */
export function RepoOverride({ repo, children }: { repo: RepoInfo | null; children: ReactNode }) {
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
