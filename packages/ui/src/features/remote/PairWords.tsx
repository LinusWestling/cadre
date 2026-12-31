import type { PendingPairing } from '@aieditor/shared';
import { Icon } from '../../design/Icon.tsx';
import { PairBridge } from '../../design/PairBridge.tsx';

/** The word check, the same for a self-managed phone and one over Connect. */
export function PairWords({
  pairing,
  busy,
  answer,
}: {
  pairing: PendingPairing;
  busy: boolean;
  answer: (accept: boolean) => void;
}) {
  return (
    <>
      <div className="t3 xs">
        {pairing.deviceName} · {pairing.kind === 'installed-app' ? 'installed app' : 'browser'}
      </div>
      <PairBridge />
      <div className="words" data-testid="pair-words">
        {pairing.words.map((w, i) => (
          <span key={w + String(i)} className="w">
            {i > 0 && <i />}
            {w}
          </span>
        ))}
      </div>
      <div className="acts">
        <button type="button" className="btn pri" disabled={busy} onClick={() => answer(true)}>
          Words match · pair
        </button>
        <button type="button" className="btn ghost" disabled={busy} onClick={() => answer(false)}>
          They don’t match
        </button>
      </div>
    </>
  );
}

export function PairDone({ name }: { name: string }) {
  return (
    <div className="stack rpair done" data-testid="pair-done">
      <PairBridge paired />
      <div className="ck">
        <span className="ic ok">
          <Icon name="check" size="s" />
        </span>
        <b>{name}</b>&nbsp;is paired
      </div>
      <div className="t3 sm">You can remove it any time in Settings → Remote &amp; devices.</div>
    </div>
  );
}
