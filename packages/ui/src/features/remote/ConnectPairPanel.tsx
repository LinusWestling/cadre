import { APP_NAME, type ConnectInvitation, type ConnectStatus } from '@aieditor/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toastError, useAction } from '../../api/action.ts';
import { useNow } from '../../design/hooks/useNow.ts';
import { Icon } from '../../design/Icon.tsx';
import { usePendingPairings } from '../../domains/remote/data.ts';
import { connectPairingEnd } from '../../domains/remote/logic.ts';
import { useApp } from '../../state/app.tsx';
import { mmss } from './PairPanel.tsx';
import { PairDone, PairWords } from './PairWords.tsx';
import { QrCode } from './QrCode.tsx';
import './remote.css';

/**
 * Pair a phone over Connect: scan, compare the words, done. The QR lives in this panel only and stops working when
 * the panel closes.
 */
export function ConnectPairPanel({
  state,
  onClose,
}: {
  state: ConnectStatus['pairing'];
  onClose: () => void;
}) {
  const { api, toast } = useApp();
  const [open, setOpen] = useState<ConnectInvitation | 'loading' | 'failed'>('loading');
  const [paired, setPaired] = useState<string | null>(null);
  const pairing = usePendingPairings().find((p) => p.connect);
  const now = useNow(1000);
  /** Only the newest request may show its QR. An older one was replaced or its panel is gone. */
  const latest = useRef(0);

  const fresh = useCallback(() => {
    const mine = ++latest.current;
    setOpen('loading');
    api.call('connect.pair', {}).then(
      (invitation) => mine === latest.current && setOpen(invitation),
      (error) => {
        if (mine !== latest.current) return;
        setOpen('failed');
        toastError(error, toast);
      },
    );
  }, [api, toast]);

  useEffect(() => {
    fresh();
    return () => {
      latest.current++;
      api.call('pairing.cancel', { connect: true }).catch(() => {});
    };
  }, [api, fresh]);

  const [answer, busy] = useAction(async (accept: boolean) => {
    if (!pairing) return;
    await api.call('pairing.confirm', { pairingId: pairing.pairingId, accept });
    if (accept) setPaired(pairing.deviceName);
    else fresh();
  });

  if (paired)
    return (
      <div className="stack gap-3">
        <PairDone name={paired} />
        <div className="row">
          <button type="button" className="btn sm" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    );

  const invitation = typeof open === 'object' ? open : null;
  const left = invitation ? new Date(invitation.expiresAt).getTime() - now : 0;
  const joined = state === 'joined' || !!pairing;
  const ended =
    state === 'tampered' || state === 'failed' || state === 'expired'
      ? connectPairingEnd[state]
      : invitation && !joined && left <= 0
        ? connectPairingEnd.expired
        : open === 'failed'
          ? 'No code could be made.'
          : null;

  return (
    <div className="stack rpair" data-testid="connect-pair-panel">
      <div className="row rpair-main">
        <div className="qrbox">
          {invitation && !joined && !ended ? (
            <QrCode text={invitation.qr} secret />
          ) : (
            <div className="qr-ph" />
          )}
        </div>
        <div className="stack grow rpair-steps">
          <div className="row">
            <span className="badge">1</span>
            <div className="stack sm">
              Open {APP_NAME} on your iPhone and scan this code. Only show it to your own phone.
              {ended ? (
                <>
                  <span className="warn-t" role="alert">
                    {ended}
                  </span>
                  <div className="row">
                    <button type="button" className="btn sm" onClick={fresh}>
                      <Icon name="refresh" size="s" />
                      New code
                    </button>
                  </div>
                </>
              ) : (
                invitation &&
                !joined && (
                  <div className="row">
                    <span className="chip">
                      <Icon name="clock" size="s" />
                      {mmss(left)}
                    </span>
                  </div>
                )
              )}
            </div>
          </div>
          <div className="row">
            <span className="badge">2</span>
            <div className="stack sm">
              {pairing
                ? 'Check this computer and the phone show the same words'
                : 'This screen and the phone show the same words. Check they match.'}
              {pairing ? (
                <PairWords pairing={pairing} busy={busy} answer={(accept) => void answer(accept)} />
              ) : (
                !ended && (
                  <div className="ck t3">
                    <span className="ic todo" />
                    {joined ? 'Phone found. Connecting…' : 'Waiting for the phone…'}
                  </div>
                )
              )}
            </div>
          </div>
        </div>
      </div>
      <div className="row">
        <button type="button" className="btn sm ghost" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
