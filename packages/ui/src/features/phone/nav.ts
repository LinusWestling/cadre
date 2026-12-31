import { useCallback, useEffect, useRef, useState } from 'react';
import type { Origin } from '../../design/motion.ts';
import type { DraftPreset } from '../../domains/agents/picks.ts';
import { goToPage, openPage, type PageStack, type SettingsTab } from './logic.ts';

export type Route =
  | { v: 'home' }
  | { v: 'chat'; id: string; req?: string; task?: boolean; from?: Origin | undefined }
  | { v: 'new'; preset?: DraftPreset }
  | { v: 'plan' }
  | { v: 'profile'; tab?: SettingsTab };
/** A page that is open: `key` keeps its state while it slides away. */
export type Page = Route & { key: number };

export interface PhoneNav {
  /** Open a session's chat; `replace` puts it in the current page's place. */
  chat(id: string, replace?: boolean, from?: Origin): void;
  task(id: string): void;
  newSession(preset?: DraftPreset): void;
  /** Plan, over the chats: its chat icon goes back with `back`. */
  plan(): void;
  /** Settings; `tab` is the pane it opens on (Account without one). */
  profile(tab?: SettingsTab): void;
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
  const [stack, setStack] = useState<PageStack<Page>>(() => {
    const link = chatLink(location.search);
    const first: PageStack<Page> = { all: [{ v: 'home', key: 0 }], at: 0 };
    if (!link) return first;
    key.current = 1;
    return openPage(first, { ...link, key: 1 });
  });
  const [leaving, setLeaving] = useState<Page | null>(null);
  const now = useRef(stack);
  const slide = useRef(false);

  const set = useCallback((next: PageStack<Page>) => {
    now.current = next;
    setStack(next);
  }, []);
  const open = useCallback(
    (r: Route, replace = false) => {
      const cur = now.current;
      const top = cur.all[cur.at];
      // The same chat again (a notification for the one on screen) is not a second page.
      const same = r.v === 'chat' && top?.v === 'chat' && top.id === r.id;
      const page: Page = { ...r, key: same ? top.key : ++key.current };
      const inPlace = same || (replace && cur.at > 0);
      if (!inPlace) history.pushState({ phone: cur.at + 1 }, '');
      set(openPage(cur, page, inPlace));
    },
    [set],
  );

  useEffect(() => {
    // The link has been read: a reload must not open it again.
    history.replaceState({ phone: 0 }, '', '/');
    for (let i = 1; i <= now.current.at; i++) history.pushState({ phone: i }, '');
    const onPop = (e: PopStateEvent) => {
      const depth = (e.state as { phone?: number } | null)?.phone ?? 0;
      const cur = now.current;
      const next = goToPage(cur, depth);
      const back = next.at < cur.at;
      setLeaving(back && slide.current ? (cur.all[cur.at] ?? null) : null);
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
    task: (id) => open({ v: 'chat', id, task: true }),
    chat: (id, replace, from) => open({ v: 'chat', id, from }, replace),
    newSession: (preset) => open({ v: 'new', ...(preset ? { preset } : {}) }),
    plan: () => open({ v: 'plan' }),
    profile: (tab) => open({ v: 'profile', ...(tab ? { tab } : {}) }),
    back: () => {
      if (now.current.at === 0 || slide.current) return;
      slide.current = true;
      history.back();
    },
  }));
  return { pages: stack.all.slice(0, stack.at + 1), leaving, nav };
}
