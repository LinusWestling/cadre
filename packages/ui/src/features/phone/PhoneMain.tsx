import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { reducedMotion, settle } from '../../design/motion.ts';
import { PlanWorkspace } from '../../domains/plan/PlanWorkspace.tsx';
import { useAccountMenu } from './AccountMenu.tsx';
import { PlanHeader } from './ChatHeader.tsx';
import { PhoneChat } from './chat/PhoneChat.tsx';
import { NewSession } from './NewSession.tsx';
import { type Page, usePages } from './nav.ts';
import { SessionList } from './SessionList.tsx';
import { SettingsPage } from './SettingsPage.tsx';

/**
 * The paired phone: the chats page with the open page (chat, new session, Plan, settings) on top of it. The
 * chats page stays mounted, so it keeps its place in the list. The account menu belongs to the shell: the chats
 * header and Plan open the same one.
 */
export function PhoneMain({ onUnpaired }: { onUnpaired: () => void }) {
  const { pages, leaving, nav } = usePages();
  const { onAccount, accountMenu } = useAccountMenu(nav);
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
      case 'plan':
        return (
          <PlanWorkspace
            phone={{
              header: (picker) => <PlanHeader picker={picker} onChat={nav.back} onAccount={onAccount} />,
            }}
          />
        );
      case 'profile':
        return <SettingsPage nav={nav} tab={p.tab ?? 'account'} onUnpaired={onUnpaired} />;
      case 'home':
        return null;
    }
  };
  const covered = top.v !== 'home';
  const list = top.v === 'profile' ? pages.at(-2) : undefined;
  const over = [
    ...(list?.v === 'plan' ? [list] : []),
    ...(covered ? [top] : []),
    ...(leaving ? [leaving] : []),
  ];

  return (
    <>
      <div className="ppage" inert={covered}>
        <SessionList nav={nav} onAccount={onAccount} />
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
      {accountMenu}
    </>
  );
}
