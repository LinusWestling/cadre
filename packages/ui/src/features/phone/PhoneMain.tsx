import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { reducedMotion, settle } from '../../design/motion.ts';
import { NotesView } from '../../domains/plan/NotesView.tsx';
import { PhoneChat } from './chat/PhoneChat.tsx';
import { NewSession } from './NewSession.tsx';
import { type Page, usePages } from './nav.ts';
import { ProfilePage } from './ProfilePage.tsx';
import { SessionList } from './SessionList.tsx';

/**
 * The paired phone: the sessions page with the open page (chat, new session, account) on top of it. The sessions
 * page stays mounted, so it keeps its place in the list.
 */
export function PhoneMain({ onUnpaired }: { onUnpaired: () => void }) {
  const { pages, leaving, nav } = usePages();
  const top = pages.at(-1) as Page;

  const active = useRef<HTMLDivElement>(null);
  const newest = useRef(0);
  useLayoutEffect(() => {
    const fresh = top.key > newest.current;
    newest.current = Math.max(newest.current, top.key);
    const el = active.current;
    if (!el || top.v !== 'chat' || !fresh || !top.from || reducedMotion()) return;
    const title = el.querySelector('h1.ttl');
    if (!title?.animate) return;
    el.classList.add('from-row');
    const rect = title.getBoundingClientRect();
    const x = top.from.left - rect.left,
      y = top.from.top - rect.top;
    title.animate(
      [
        { transform: `translate(${x}px,${y}px) scale(.9)`, transformOrigin: 'left center' },
        { transform: 'none', transformOrigin: 'left center' },
      ],
      { duration: 335, easing: settle },
    );
  }, [top]);
  const body = (p: Page): ReactNode => {
    switch (p.v) {
      case 'chat':
        return <PhoneChat showTask={!!p.task} sessionId={p.id} staleReq={p.req ?? null} nav={nav} />;
      case 'new':
        return <NewSession nav={nav} preset={p.preset} />;
      case 'notes':
        return <NotesView mobile={{ back: nav.back, open: nav.notes, target: p.target }} />;
      case 'profile':
        return <ProfilePage nav={nav} onUnpaired={onUnpaired} />;
      case 'home':
        return null;
    }
  };
  const covered = top.v !== 'home';
  const list = top.v === 'notes' && top.target ? pages.at(-2) : undefined;
  const over = [
    ...(list?.v === 'notes' ? [list] : []),
    ...(covered ? [top] : []),
    ...(leaving ? [leaving] : []),
  ];

  return (
    <>
      <div className="ppage" inert={covered}>
        <SessionList nav={nav} />
      </div>
      {over.map((p) => (
        <div
          ref={p === top ? active : null}
          key={p.key}
          className={`ppage over${p === leaving ? ' out' : ''}`}
          inert={p !== top}
        >
          {body(p)}
        </div>
      ))}
    </>
  );
}
