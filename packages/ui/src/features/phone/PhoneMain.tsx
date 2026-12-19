import type { ReactNode } from 'react';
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

  const body = (p: Page): ReactNode => {
    switch (p.v) {
      case 'chat':
        return <PhoneChat showTask={!!p.task} sessionId={p.id} staleReq={p.req ?? null} nav={nav} />;
      case 'new':
        return <NewSession nav={nav} preset={p.preset} />;
      case 'profile':
        return <ProfilePage nav={nav} onUnpaired={onUnpaired} />;
      case 'home':
        return null;
    }
  };
  const covered = top.v !== 'home';
  const over = [...(covered ? [top] : []), ...(leaving ? [leaving] : [])];

  return (
    <>
      <div className="ppage" inert={covered}>
        <SessionList nav={nav} />
      </div>
      {over.map((p) => (
        <div key={p.key} className={`ppage over${p === leaving ? ' out' : ''}`} inert={p === leaving}>
          {body(p)}
        </div>
      ))}
    </>
  );
}
