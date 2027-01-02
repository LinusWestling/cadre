import { APP_NAME } from '@aieditor/shared';
import { useEffect, useRef, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { Modal } from '../../design/Modal.tsx';
import type { SubscriptionHere } from '../../domains/account/data.ts';
import { accountFlow } from '../../domains/account/flow.ts';
import { ReplaceDevice } from '../../domains/account/ReplaceDevice.tsx';
import { useSubscriptionActions } from '../../domains/account/SubscriptionRows.tsx';
import { type PairStep, PRICE, type SubscriptionButton } from '../../domains/account/subscriptionLogic.ts';
import { useApp } from '../../state/app.tsx';
import { addComputer } from './logic.ts';

const ROW = { id: 'pair', title: '', buttons: [] };

/**
 * What stands between a phone and its code when Connect needs a subscription. It goes on by itself: the host shows the code
 * as soon as this computer is one of the devices.
 */
export function PairSubscribe({
  step,
  here,
  onOther,
  onClose,
}: {
  step: Exclude<PairStep, 'go'>;
  here: SubscriptionHere;
  /** Pick Tailscale or Cloudflare. */
  onOther: () => void;
  onClose: () => void;
}) {
  const { api } = useApp();
  const { press, busy, working } = useSubscriptionActions(here);
  const [signIn, signingIn] = useAction(() => accountFlow(api).signIn('connect'));
  const [addHere, adding] = useAction(() => addComputer(api));
  const [failed, setFailed] = useState(false);
  // There is room, and somebody wants Connect here right now. So nobody is asked. Once: a failure waits for a press.
  const added = useRef(false);
  const add = async () => {
    setFailed(false);
    if (!(await addHere())) setFailed(true);
  };
  useEffect(() => {
    // Somebody said which device goes. If it had gone already, there is room now.
    if (step === 'replace') added.current = false;
    if (step !== 'add' || added.current) return;
    added.current = true;
    void add();
  });

  if (step === 'replace' && here.sub)
    return <ReplaceDevice sub={here.sub} onClose={onClose} onDone={() => {}} />;

  const button = (b: SubscriptionButton, doing: string) => (
    <button
      type="button"
      className={`btn${b.tone ? ` ${b.tone}` : ''}`}
      disabled={busy}
      aria-busy={working(b, ROW)}
      onClick={() => press(b, ROW)}
    >
      {working(b, ROW) ? doing : b.label}
    </button>
  );
  const other = (
    <button type="button" className="btn ghost" onClick={onOther}>
      Use Tailscale or Cloudflare
    </button>
  );
  const view = {
    subscribe: {
      title: `${APP_NAME} Connect needs a subscription`,
      body: (
        <div className="stack gap-3">
          <span>
            14 days free for new subscribers, then {PRICE}. For three devices: computers and phones together.
          </span>
          {here.sub?.state === 'out' && (
            <span>
              Already subscribed?{' '}
              <button
                type="button"
                className="bare pair-signin"
                disabled={signingIn}
                onClick={() => void signIn()}
              >
                Sign in
              </button>
            </span>
          )}
        </div>
      ),
      buttons: (
        <>
          {other}
          {button({ does: 'subscribe', label: 'Subscribe', tone: 'pri' }, 'Opening…')}
        </>
      ),
    },
    browser: here.unopened
      ? {
          title: 'Your browser didn’t open',
          body: 'Copy the link and open it in any browser on this computer.',
          buttons: (
            <>
              {button({ does: 'cancel', label: 'Cancel', tone: 'ghost' }, 'Cancel')}
              {button({ does: 'copy', label: 'Copy link' }, 'Copy link')}
            </>
          ),
        }
      : {
          title: 'Finish in your browser',
          body: `${APP_NAME} continues here by itself.`,
          buttons: (
            <>
              {button({ does: 'cancel', label: 'Cancel', tone: 'ghost' }, 'Cancel')}
              {button({ does: 'again', label: 'Open again' }, 'Opening…')}
            </>
          ),
        },
    pending: {
      title: 'Not confirmed yet',
      body: 'It can take a few minutes. Don’t pay again.',
      buttons: button({ does: 'check', label: 'Check again' }, 'Checking…'),
    },
    silent: {
      title: 'Couldn’t check your subscription',
      body: 'We didn’t get an answer. Try again in a moment.',
      buttons: (
        <>
          {other}
          {button({ does: 'check', label: 'Retry' }, 'Checking…')}
        </>
      ),
    },
    wait: { title: 'Checking your subscription…', body: null, buttons: other },
    add: failed
      ? {
          title: 'This computer wasn’t added',
          body: 'Check your internet connection and try again.',
          buttons: (
            <>
              {other}
              <button type="button" className="btn pri" disabled={adding} onClick={() => void add()}>
                Try again
              </button>
            </>
          ),
        }
      : { title: 'Adding this computer…', body: null, buttons: other },
    replace: { title: '', body: null, buttons: null },
  }[step];
  return (
    <Modal
      title={view.title}
      origin={null}
      size="s"
      onClose={onClose}
      testId={`pair-${step}`}
      footer={view.buttons}
    >
      <div className="t2 sm" role="status">
        {view.body}
      </div>
    </Modal>
  );
}
