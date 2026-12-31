import { APP_NAME } from '@aieditor/shared';
import { useCallback, useEffect, useState } from 'react';
import { Icon } from '../design/Icon.tsx';
import { useApp } from '../state/app.tsx';
import { hasUnsavedWork } from '../state/unsaved.ts';

/** The UI build this window loaded: the hashed entry script (`/assets/index-<hash>.js`). Null in dev. */
function loadedEntry(): string | null {
  const s = document.querySelector<HTMLScriptElement>('script[type=module][src*="/assets/index-"]');
  return s ? (new URL(s.src, location.href).pathname.split('/').pop() ?? null) : null;
}

/** The entry the daemon serves now, read from its index.html. Null when it cannot be read. */
async function servedEntry(): Promise<string | null> {
  try {
    const html = await (await fetch(`${location.origin}/`, { cache: 'no-store' })).text();
    return /\/assets\/(index-[\w-]+\.js)/.exec(html)?.[1] ?? null;
  } catch {
    return null;
  }
}

const RELOAD_KEY = `${APP_NAME}.staleReloadAt`;
const LAZY_FAIL = /dynamically imported module|Importing a module script failed|Unable to preload/i;

/**
 * A rebuild under a running window deletes the old hashed chunks, so the next lazy import 404s.
 * This notices that (failed preload, or the daemon restarting on a different UI build), reloads on its own
 * when nothing would be lost, and otherwise shows a calm banner with a Reload button.
 */
export function StaleBuild() {
  const { api, conn } = useApp();
  const [stale, setStale] = useState(false);

  const mark = useCallback(() => setStale(true), []);

  // A failed lazy chunk: Vite's preload event, or the bare rejected dynamic import.
  useEffect(() => {
    const onPreload = (e: Event) => {
      e.preventDefault();
      mark();
    };
    const onReject = (e: PromiseRejectionEvent) => {
      const msg = e.reason instanceof Error ? e.reason.message : String(e.reason ?? '');
      if (LAZY_FAIL.test(msg)) {
        e.preventDefault();
        mark();
      }
    };
    window.addEventListener('vite:preloadError', onPreload);
    window.addEventListener('unhandledrejection', onReject);
    return () => {
      window.removeEventListener('vite:preloadError', onPreload);
      window.removeEventListener('unhandledrejection', onReject);
    };
  }, [mark]);

  // Connected: is the daemon serving another UI build than this window loaded? Also on the first
  // connect, and when the daemon speaks another protocol (4400), which an old build can only fix by
  // reloading.
  const outdated = conn === 'offline' && api.lastClose?.code === 4400;
  useEffect(() => {
    if (conn !== 'open' && !outdated) return;
    const mine = loadedEntry();
    if (!mine) return;
    void servedEntry().then((now) => now && now !== mine && mark());
  }, [conn, outdated, mark]);

  const reload = useCallback(() => {
    try {
      sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
    } catch {}
    location.reload();
  }, []);

  // Nothing unsaved: reload by itself (at most once every 15 s, so a broken build cannot loop).
  useEffect(() => {
    if (!stale) return;
    const t = setInterval(() => {
      const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
      if (!hasUnsavedWork() && Date.now() - last > 15_000) reload();
    }, 1500);
    return () => clearInterval(t);
  }, [stale, reload]);

  if (!stale) return null;
  return (
    <div className="stale-banner" role="status" data-testid="stale-build">
      <Icon name="refresh" size="s" />
      <span>
        {APP_NAME} was updated.
        {hasUnsavedWork() ? ' Save your changes, then reload.' : ''}
      </span>
      <button type="button" className="btn sm pri" onClick={reload}>
        Reload
      </button>
    </div>
  );
}
