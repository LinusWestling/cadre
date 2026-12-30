import { useEffect, useRef, useState } from 'react';
import { DEVICE_TOKEN_KEY } from '../../api/client.ts';
import { useDialogFocus } from '../../design/hooks/useDialogFocus.ts';
import { useApp } from '../../state/app.tsx';
import { keyboardOccludesPhone, phoneGate, watchSlow } from './logic.ts';
import { ConfirmPage, InstallPage, OfflinePage, PairPage, RevokedPage, rememberHost } from './PhoneGate.tsx';
import { PhoneMain } from './PhoneMain.tsx';
import { registerSw, resyncPush } from './push.ts';
import './phone.css';

type Phase = 'install' | 'pair' | 'confirm' | 'main';

/**
 * The companion PWA (D6): every window without a desktop token. Install page → pair (typed code
 * + word check) → notifications → sessions and chat. Revoked and offline states replace the app.
 */
export function PhoneApp() {
  const { api, conn, toastMsg } = useApp();
  useDialogFocus();
  const paired = () => !!localStorage.getItem(DEVICE_TOKEN_KEY);
  const [phase, setPhase] = useState<Phase>(() =>
    location.pathname === '/install' && !paired() ? 'install' : paired() ? 'main' : 'pair',
  );
  const hadToken = useRef(paired());
  const appRef = useRef<HTMLDivElement>(null);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    document.documentElement.classList.add('phone-ui');
    registerSw();
  }, []);
  useEffect(() => {
    const viewport = window.visualViewport;
    const app = appRef.current;
    if (!viewport || !app) return;
    let restingWidth = window.innerWidth;
    let restingHeight = window.innerHeight;
    let frame = 0;
    // On iOS the keyboard can pan the visual viewport, and its reported height can lag on dismiss.
    // Only override the fixed shell while an editable is focused and the visible area has shrunk.
    function fitVisibleViewport() {
      if (!viewport || !app) return;
      const { innerHeight, innerWidth } = window;
      const active = document.activeElement;
      const editing =
        active instanceof HTMLElement &&
        app.contains(active) &&
        (active.isContentEditable || active.matches(':is(input, textarea):read-write'));
      if (!editing || restingWidth !== innerWidth) {
        restingWidth = innerWidth;
        restingHeight = innerHeight;
      }
      const keyboard = keyboardOccludesPhone(
        innerHeight,
        viewport.height,
        viewport.scale,
        editing,
        restingHeight,
      );
      app.toggleAttribute('data-keyboard', keyboard);
      if (keyboard) {
        const height = `${viewport.height}px`;
        const resized = app.style.getPropertyValue('--phone-height') !== height;
        app.style.setProperty('--phone-height', height);
        app.style.setProperty('--phone-top', `${viewport.offsetTop}px`);
        // WebKit can pan to Other before the question panel shrinks, leaving the field below the keyboard.
        if (resized && active?.closest('.pask.q')) active.scrollIntoView({ block: 'center' });
      } else {
        app.style.removeProperty('--phone-height');
        app.style.removeProperty('--phone-top');
      }
    }
    const fitAfterFocus = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fitVisibleViewport);
    };
    fitVisibleViewport();
    window.addEventListener('resize', fitVisibleViewport);
    viewport.addEventListener('resize', fitVisibleViewport);
    viewport.addEventListener('scroll', fitVisibleViewport);
    app.addEventListener('focusin', fitAfterFocus);
    app.addEventListener('focusout', fitAfterFocus);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', fitVisibleViewport);
      viewport.removeEventListener('resize', fitVisibleViewport);
      viewport.removeEventListener('scroll', fitVisibleViewport);
      app.removeEventListener('focusin', fitAfterFocus);
      app.removeEventListener('focusout', fitAfterFocus);
    };
  }, []);
  useEffect(() => watchSlow(api, setSlow), [api]);
  useEffect(() => {
    if (conn === 'open' && phase === 'main') resyncPush(api).catch(() => {});
  }, [api, conn, phase]);

  const toPair = () => {
    hadToken.current = false;
    if (location.pathname !== '/') history.replaceState(null, '', '/');
    setPhase('pair');
  };

  rememberHost(api.app?.hostname);
  const closeCode = api.lastClose?.code;
  const gate = phoneGate({
    conn,
    closeCode,
    hadToken: hadToken.current,
    paired: paired(),
    seenOpen: !!api.lastOpenAt,
    slow,
  });
  let body: React.ReactNode = null;
  // Once shown, the app stays mounted through a reconnect (hidden behind "offline"), so drafts and the
  // open screen survive.
  let main = false;
  if (phase === 'install') body = <InstallPage onOpened={toPair} />;
  else if (phase === 'pair')
    body = (
      <PairPage
        onPaired={() => {
          hadToken.current = true;
          setPhase('confirm');
        }}
      />
    );
  else if (phase === 'confirm') body = <ConfirmPage onDone={() => setPhase('main')} />;
  else {
    main = gate.main;
    if (gate.page === 'revoked' || gate.page === 'unknown')
      body = (
        <RevokedPage
          revoked={gate.page === 'revoked'}
          onPair={toPair}
          onRetry={paired() ? () => api.retry() : undefined}
        />
      );
    else if (gate.page === 'offline')
      body = <OfflinePage lastSeen={api.lastOpenAt} onRetry={() => api.retry()} />;
    else if (gate.page === 'connecting') body = <div className="pcenter t3 sm">Connecting…</div>;
  }

  return (
    <div className="phone app" ref={appRef}>
      {main && (
        <div className="pmain" hidden={!!body}>
          <PhoneMain onUnpaired={toPair} />
        </div>
      )}
      {body && <div className="pbody">{body}</div>}
      {toastMsg && (
        <div className={`toast app ${toastMsg.level} ptoast`} role="status">
          {toastMsg.text}
          {toastMsg.action && (
            <button type="button" className="btn" onClick={toastMsg.action.run}>
              {toastMsg.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
