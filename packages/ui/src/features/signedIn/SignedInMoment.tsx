import { useEffect, useRef, useState } from 'react';
import { useArrivals } from '../../domains/account/data.ts';
import { useOverlays } from '../../state/overlays.ts';
import { playMoment } from './moment.ts';
import './moment.css';

/** A screen reader has noticed the words by then. */
const TELLING = 3000;

/** When a sign-in that began in this window arrives: the film, and a word for a screen reader. Nothing otherwise. */
export function SignedInMoment() {
  const arrivals = useArrivals();
  const { settings } = useOverlays();
  // Settings → Account says it itself.
  const elsewhere = useRef(false);
  elsewhere.current = settings !== 'account';
  const before = useRef(arrivals);
  /** The arrival that is being told. */
  const [said, setSaid] = useState<number>();
  useEffect(() => {
    if (arrivals === before.current) return;
    before.current = arrivals;
    setSaid(elsewhere.current ? arrivals : undefined);
    // It is news and not a state: somebody may sign out.
    const old = setTimeout(() => setSaid(undefined), TELLING);
    const stop = playMoment();
    return () => {
      clearTimeout(old);
      stop();
    };
  }, [arrivals]);
  return (
    <p className="vh" role="status">
      {said && <span key={said}>You’re signed in.</span>}
    </p>
  );
}
