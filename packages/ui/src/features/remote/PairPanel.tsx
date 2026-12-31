import { APP_NAME, type PairingCode } from '@aieditor/shared';
import { useCallback, useEffect, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useEvent } from '../../api/hooks.ts';
import { useNow } from '../../design/hooks/useNow.ts';
import { Icon } from '../../design/Icon.tsx';
import { usePendingPairings, useRemoteStatus } from '../../domains/remote/data.ts';
import { useApp } from '../../state/app.tsx';
import { TAILSCALE_PHONE_SETUP } from './logic.ts';
import { PairDone, PairWords } from './PairWords.tsx';
import { QrCode } from './QrCode.tsx';
import './remote.css';

export const fmtCode = (c: string) => `${c.slice(0, 4)} ${c.slice(4)}`;
export const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * ob-pair: QR to the install page, the one-time code, and the word check. The code is cancelled
 * when this panel closes, so a code never outlives the screen that shows it.
 */
export function PairPanel() {
  const { api, toast } = useApp();
  const remote = useRemoteStatus();
  const pending = usePendingPairings();
  const [code, setCode] = useState<PairingCode | null>(null);
  const now = useNow(1000);
  const [paired, setPaired] = useState<string | null>(null);

  const fresh = useCallback(() => {
    api.call('pairing.start', {}).then(setCode, (e: Error) => toast(e.message, 'error'));
  }, [api, toast]);

  useEffect(() => {
    fresh();
    return () => {
      api.call('pairing.cancel', {}).catch(() => {});
    };
  }, [api, fresh]);

  useEvent('pairing.resolved', (r) => {
    if (r.outcome === 'expired') toast('The phone waited too long. Start again.', 'error');
  });

  const left = code ? new Date(code.expiresAt).getTime() - now : 0;
  const expired = !!code && left <= 0;
  const p = pending.find((item) => !item.connect);

  const [answer, busy] = useAction(async (accept: boolean) => {
    if (!p) return;
    await api.call('pairing.confirm', { pairingId: p.pairingId, accept });
    if (accept) setPaired(p.deviceName);
    else fresh();
  });

  if (paired) return <PairDone name={paired} />;

  return (
    <div className="stack rpair" data-testid="pair-panel">
      {remote.state !== 'on' && (
        <div className="chip warn">
          <Icon name="warn" size="s" />
          Remote access is off: only a browser on this computer can reach {APP_NAME}.
        </div>
      )}
      {remote.provider === 'tailscale' && remote.state === 'on' && (
        <div className="t2 sm">{TAILSCALE_PHONE_SETUP}</div>
      )}
      <div className="row rpair-main">
        <div className="qrbox">{code ? <QrCode text={code.installUrl} /> : <div className="qr-ph" />}</div>
        <div className="stack grow rpair-steps">
          <div className="row">
            <span className="badge">1</span>
            <div className="sm">
              Scan with the phone camera and <b>Add to Home Screen</b>. This code only opens the install page.
              {code && <div className="mono xs t3 ell">{code.installUrl}</div>}
            </div>
          </div>
          <div className="row">
            <span className="badge">2</span>
            <div className="stack sm">
              Open {APP_NAME} from the Home Screen, then type
              <div className="row">
                <span className={`mono rpair-code${expired ? ' t3 expired' : ''}`} data-testid="pair-code">
                  {code ? fmtCode(code.code) : '···· ····'}
                </span>
                {code && !expired && (
                  <span className="chip">
                    <Icon name="clock" size="s" />
                    {mmss(left)}
                  </span>
                )}
                {expired && (
                  <button type="button" className="btn sm" onClick={fresh}>
                    <Icon name="refresh" size="s" />
                    New code
                  </button>
                )}
              </div>
            </div>
          </div>
          <div className="row">
            <span className="badge">3</span>
            <div className="stack sm">
              {p
                ? 'Check this computer and the phone show the same words'
                : 'After you type the code, this screen and the phone show the same words. Check they match.'}
              {p ? (
                <PairWords pairing={p} busy={busy} answer={(accept) => void answer(accept)} />
              ) : (
                <div className="ck t3">
                  <span className="ic todo" />
                  Waiting for the phone…
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
