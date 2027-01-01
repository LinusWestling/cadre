import type { PendingPairing } from '@aieditor/shared';
import { Dot } from '../../design/Dot.tsx';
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
      <b>Same words on {pairing.deviceName}?</b>
      <span className="sm">Pairing gives this phone full access.</span>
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
        <button
          type="button"
          className="btn pri"
          disabled={busy}
          aria-label="Words match, pair phone"
          onClick={() => answer(true)}
        >
          Pair
        </button>
        <button
          type="button"
          className="btn ghost"
          disabled={busy}
          aria-label="Words do not match, reject phone"
          onClick={() => answer(false)}
        >
          Reject
        </button>
      </div>
    </>
  );
}

export function PairDone({ name }: { name: string }) {
  return (
    <div className="stack rpair" role="status" data-testid="pair-done">
      <PairBridge paired />
      <div className="ck">
        <Dot tone="ok" />
        <span>
          Paired with <b>{name}</b>
        </span>
      </div>
    </div>
  );
}
