import type { GitStatus } from '@aieditor/shared';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { useEvent, useRpc } from '../../api/hooks.ts';
import { Icon } from '../../design/Icon.tsx';
import type { DraftPreset } from '../../domains/agents/picks.ts';
import { usePermissions, useSpawnRequests } from '../../domains/sessions/data.ts';
import { useApp } from '../../state/app.tsx';
import { PhoneChat } from './chat/PhoneChat.tsx';
import { useRepoSessions } from './data.ts';
import { branchLine } from './logic.ts';
import { NewSession } from './NewSession.tsx';
import { ProfilePage } from './ProfilePage.tsx';
import { SessionList } from './SessionList.tsx';

type Route =
  | { v: 'home' }
  | { v: 'chat'; id: string; req?: string }
  | { v: 'new'; prompt?: string; preset?: DraftPreset }
  | { v: 'profile' };

export interface PhoneNav {
  chat(id: string, replace?: boolean): void;
  newSession(prompt?: string, preset?: DraftPreset): void;
  profile(): void;
  back(): void;
  /** The profile button for page headers (top right, as on desktop). */
  me: ReactNode;
}

/** Deep link from a notification: `/?session=<id>[&req=<permission id>]`. */
function initialRoute(): Route | null {
  const q = new URLSearchParams(location.search);
  const id = q.get('session');
  if (!id) return null;
  history.replaceState(null, '', '/');
  return { v: 'chat', id, ...(q.get('req') ? { req: q.get('req') as string } : {}) };
}

/** The paired phone: sessions, chat, new-session and account pages. */
export function PhoneMain({ onUnpaired }: { onUnpaired: () => void }) {
  const { api, repo, setRepo, labelOf } = useApp();
  const [stack, setStack] = useState<Route[]>(() => {
    const init = initialRoute();
    return init ? [{ v: 'home' }, init] : [{ v: 'home' }];
  });
  const sessions = useRepoSessions();
  const perms = usePermissions();
  const spawns = useSpawnRequests();
  const statusRpc = useRpc('git.status', repo && repo.kind === 'repo' ? { repoId: repo.id } : null);
  const [status, setStatus] = useState<GitStatus | undefined>();
  useEffect(() => setStatus(statusRpc.data), [statusRpc.data]);
  useEvent('git.changed', (s) => s.repoId === repo?.id && setStatus(s));
  const recent = useRpc('repo.recent', {});

  // A tapped notification while the app is open (service worker → postMessage).
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const on = (e: MessageEvent) => {
      const url = (e.data as { navigate?: string })?.navigate;
      if (!url) return;
      const q = new URL(url, location.origin).searchParams;
      const id = q.get('session');
      if (id)
        setStack([
          { v: 'home' },
          { v: 'chat', id, ...(q.get('req') ? { req: q.get('req') as string } : {}) },
        ]);
    };
    navigator.serviceWorker.addEventListener('message', on);
    return () => navigator.serviceWorker.removeEventListener('message', on);
  }, []);

  const push = useCallback(
    (r: Route, replace = false) => setStack((s) => (replace ? [...s.slice(0, -1), r] : [...s, r])),
    [],
  );
  const back = useCallback(() => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s)), []);

  const me = (
    <button
      type="button"
      className="btn icon ghost paccount"
      onClick={() => push({ v: 'profile' })}
      aria-label="Account"
      data-testid="ph-me"
    >
      <Icon name="user" size="l" />
    </button>
  );
  const nav: PhoneNav = {
    chat: (id, replace) => push({ v: 'chat', id }, replace),
    newSession: (prompt, preset) =>
      setStack([{ v: 'home' }, { v: 'new', ...(prompt ? { prompt } : {}), ...(preset ? { preset } : {}) }]),
    profile: () => push({ v: 'profile' }),
    back,
    me,
  };

  const route = stack[stack.length - 1] as Route;
  let page: ReactNode;
  if (route.v === 'profile') page = <ProfilePage nav={nav} onUnpaired={onUnpaired} />;
  else if (route.v === 'chat')
    page = <PhoneChat key={route.id} sessionId={route.id} staleReq={route.req ?? null} nav={nav} />;
  else if (route.v === 'new')
    page = <NewSession nav={nav} initialPrompt={route.prompt} preset={route.preset} />;
  else
    page = (
      <>
        <div className="phd psessions-header">
          <div className="grow">
            <h1>Sessions</h1>
            <label className="prepo rel">
              <span className="row gap-1 ttl">
                <span className="ell">{repo ? labelOf(repo) : 'No repository'}</span>
                <Icon name="cd" size="s" />
              </span>
              {status && <span className="psessions-branch ell">{branchLine(status)}</span>}
              <select
                aria-label="Repository"
                value={repo?.id ?? ''}
                onChange={(e) => api.call('repo.get', { repoId: e.target.value }).then(setRepo, () => {})}
                className="poverlay"
              >
                {(recent.data ?? []).map((r) => (
                  <option key={r.id} value={r.id}>
                    {labelOf(r)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <button
            type="button"
            className="btn icon pri"
            onClick={() => nav.newSession()}
            aria-label="New session"
            disabled={!repo}
          >
            <Icon name="plus" />
          </button>
          {me}
        </div>
        <div className="pbody">
          <SessionList sessions={sessions} perms={perms} spawns={spawns} nav={nav} />
        </div>
      </>
    );

  return page;
}
