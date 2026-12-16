import { useCallback, useEffect, useRef, useState } from 'react';
import type { DraftPreset } from '../../domains/agents/picks.ts';
import { afterPop } from './logic.ts';

export type Route =
  | { v: 'home' }
  | { v: 'chat'; id: string; req?: string }
  | { v: 'new'; preset?: DraftPreset }
  | { v: 'profile' };
/** A page that is open: `key` keeps its state while it slides away. */
export type Page = Route & { key: number };

export interface PhoneNav {
  /** Open a session's chat; `replace` puts it in the current page's place. */
  chat(id: string, replace?: boolean): void;
  newSession(preset?: DraftPreset): void;
  profile(): void;
  back(): void;
}

/** How long a page slides (phone.css --ph-slide); it is taken away after that. */
const SLIDE_MS = 260;

/** Deep link from a notification: `/?session=<id>[&req=<permission id>]`. */
function chatLink(search: string): Route | null {
  const q = new URLSearchParams(search);
  const id = q.get('session');
  return id ? { v: 'chat', id, ...(q.get('req') ? { req: q.get('req') as string } : {}) } : null;
}

/**
 * The phone's pages as a stack that follows the browser's history, so the system's own back (Android's button,
 * the iPhone's swipe from the edge) goes one page back instead of leaving the app. Only our own back button
 * slides the page away: the system draws its own movement.
 */
export function usePages(): { pages: Page[]; leaving: Page | null; nav: PhoneNav } {
  const key = useRef(0);
  const [pages, setPages] = useState<Page[]>(() => {
    const link = chatLink(location.search);
    const first: Page = { v: 'home', key: 0 };
    if (!link) return [first];
    key.current = 1;
    return [first, { ...link, key: 1 }];
  });
  const [leaving, setLeaving] = useState<Page | null>(null);
  const now = useRef(pages);
  const slide = useRef(false);

  const set = useCallback((next: Page[]) => {
    now.current = next;
    setPages(next);
  }, []);
  const open = useCallback(
    (r: Route, replace = false) => {
      const cur = now.current;
      const top = cur.at(-1);
      // The same chat again (a notification for the one on screen) is not a second page.
      const same = r.v === 'chat' && top?.v === 'chat' && top.id === r.id;
      const page: Page = { ...r, key: same ? top.key : ++key.current };
      if (same || (replace && cur.length > 1)) return set([...cur.slice(0, -1), page]);
      history.pushState({ phone: cur.length }, '');
      set([...cur, page]);
    },
    [set],
  );

  useEffect(() => {
    // The link has been read: a reload must not open it again.
    history.replaceState({ phone: 0 }, '', '/');
    for (let i = 1; i < now.current.length; i++) history.pushState({ phone: i }, '');
    const onPop = (e: PopStateEvent) => {
      const depth = (e.state as { phone?: number } | null)?.phone ?? 0;
      const cur = now.current;
      const next = afterPop(cur, depth);
      if (next === cur) return;
      if (slide.current) setLeaving(cur.at(-1) ?? null);
      slide.current = false;
      set(next);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [set]);

  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => setLeaving(null), SLIDE_MS);
    return () => clearTimeout(t);
  }, [leaving]);

  // A tapped notification while the app is open (service worker → postMessage).
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const on = (e: MessageEvent) => {
      const url = (e.data as { navigate?: string })?.navigate;
      const link = url ? chatLink(new URL(url, location.origin).search) : null;
      if (link) open(link);
    };
    navigator.serviceWorker.addEventListener('message', on);
    return () => navigator.serviceWorker.removeEventListener('message', on);
  }, [open]);

  const [nav] = useState<PhoneNav>(() => ({
    chat: (id, replace) => open({ v: 'chat', id }, replace),
    newSession: (preset) => open({ v: 'new', ...(preset ? { preset } : {}) }),
    profile: () => open({ v: 'profile' }),
    back: () => {
      if (now.current.length < 2) return;
      slide.current = true;
      history.back();
    },
  }));
  return { pages, leaving, nav };
}
