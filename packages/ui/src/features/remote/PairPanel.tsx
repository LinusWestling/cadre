import { APP_NAME, type ConnectStatus, type PairingInvitation } from '@aieditor/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toastError, useAction } from '../../api/action.ts';
import { useEvent } from '../../api/hooks.ts';
import { Dot } from '../../design/Dot.tsx';
import { useNow } from '../../design/hooks/useNow.ts';
import { usePendingPairings } from '../../domains/remote/data.ts';
import { connectPairingEnd } from '../../domains/remote/logic.ts';
import { useApp } from '../../state/app.tsx';
import { fmtCode, mmss, pairingLost } from './logic.ts';
import { PairDone, PairWords } from './PairWords.tsx';
import { QrCode } from './QrCode.tsx';
import { BackButton } from './RemoteSetup.tsx';
import './remote.css';

/**
 * Show the QR, then the words, for one phone. The QR holds a one-time secret: it lives in this panel only and stops
 * working when the panel closes.
 */
export function PairPanel({
  route,
  state,
  onBack,
  onDone,
}: {
  /** `direct`: over the user's own Tailscale or Cloudflare. */
  route: 'connect' | 'direct';
  state?: ConnectStatus['pairing'];
  onBack: () => void;
  onDone: () => void;
}) {
  const { api, toast } = useApp();
  const relay = route === 'connect';
  const [open, setOpen] = useState<PairingInvitation | 'loading' | 'failed' | 'ended'>('loading');
  const [paired, setPaired] = useState<string | null>(null);
  const pairing = usePendingPairings().find((p) => !!p.connect === relay);
  const now = useNow(1000);
  /** Only the newest request may show its QR. An older one was replaced or its panel is gone. */
  const latest = useRef(0);

  const fresh = useCallback(
    (typed = false) => {
      const mine = ++latest.current;
      setOpen('loading');
      const start: Promise<PairingInvitation> = relay
        ? api.call('connect.pair', {})
        : api.call('pairing.start', typed ? { typed } : {});
      start.then(
        (invitation) => mine === latest.current && setOpen(invitation),
        (error) => {
          if (mine !== latest.current) return;
          setOpen('failed');
          toastError(error, toast);
        },
      );
    },
    [api, toast, relay],
  );

  useEffect(() => {
    fresh();
    return () => {
      latest.current++;
      api.call('pairing.cancel', relay ? { connect: true } : {}).catch(() => {});
    };
  }, [api, fresh, relay]);

  // A direct code was consumed when the words appeared. Never show it again if we miss the resolution.
  useEffect(() => {
    if (pairing && !relay) setOpen('ended');
  }, [pairing, relay]);

  useEvent('pairing.resolved', (r) => {
    if (r.pairingId === pairing?.pairingId && pairingLost(relay, r.outcome)) setOpen('ended');
  });

  const [answer, busy] = useAction(async (accept: boolean) => {
    if (!pairing) return;
    const mine = latest.current;
    await api.call('pairing.confirm', { pairingId: pairing.pairingId, accept });
    if (mine !== latest.current) return;
    if (accept) setPaired(pairing.deviceName);
    else fresh();
  });

  if (paired)
    return (
      <div className="stack rpair">
        <PairDone name={paired} />
        <button type="button" className="btn pri" onClick={onDone}>
          Done
        </button>
      </div>
    );
  if (pairing)
    return (
      <div className="stack rpair" data-testid="pair-panel">
        <PairWords pairing={pairing} busy={busy} answer={(accept) => void answer(accept)} />
      </div>
    );

  // The resolution event can precede the confirmation reply.
  if (busy)
    return (
      <div className="stack rpair" role="status">
        Confirming…
      </div>
    );

  const invitation = typeof open === 'object' ? open : null;
  const joined = relay && state === 'joined' && open !== 'ended';
  // The clock ticks once a second, so it can be a moment behind the invitation.
  const left = invitation ? new Date(invitation.expiresAt).getTime() - Math.max(now, Date.now()) : 0;
  const ended =
    open === 'failed'
      ? 'Could not create a code.'
      : open === 'ended'
        ? connectPairingEnd.expired
        : relay && (state === 'tampered' || state === 'failed' || state === 'expired')
          ? connectPairingEnd[state]
          : invitation && !joined && left <= 0
            ? connectPairingEnd.expired
            : null;

  return (
    <div className="stack rpair" data-testid="pair-panel">
      {ended ? (
        <>
          <span className="warn-t sm" role="alert">
            {ended}
          </span>
          <button type="button" className="btn pri" onClick={() => fresh()}>
            New code
          </button>
        </>
      ) : joined ? (
        <div className="ck" role="status">
          <Dot tone="run" />
          Phone found
        </div>
      ) : invitation?.typed ? (
        <>
          <b>Enter in {APP_NAME} on your phone</b>
          <span className="mono sm">{invitation.typed.address}</span>
          <span className="mono rpair-code" data-testid="pair-code">
            {fmtCode(invitation.typed.code)}
          </span>
        </>
      ) : (
        <>
          <b>Scan with {APP_NAME} on your phone</b>
          <div className="qrbox">
            {invitation?.qr ? <QrCode text={invitation.qr} /> : <div className="qr-ph" />}
          </div>
        </>
      )}
      {invitation && !ended && !joined && <span className="mono xs t3">{mmss(left)}</span>}
      <div className="row rpair-foot">
        <BackButton onClick={onBack} />
        {!relay && invitation && !ended && (
          <button type="button" className="btn ghost" onClick={() => fresh(!invitation.typed)}>
            {invitation.typed ? 'Show QR' : 'Use code'}
          </button>
        )}
      </div>
    </div>
  );
}
