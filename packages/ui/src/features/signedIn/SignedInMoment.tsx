import { useEffect, useRef, useState } from 'react';
import { useArrivals } from '../../domains/account/data.ts';
import { useOverlays } from '../../state/overlays.ts';
import { playMoment } from './moment.ts';
import './moment.css';

/** When a sign-in that began in this window arrives: the film, and a word for a screen reader. Nothing otherwise. */
export function SignedInMoment() {
  const arrivals = useArrivals();
  const { settings } = useOverlays();
  // Settings → Account says it itself.
  const elsewhere = useRef(false);
  elsewhere.current = settings !== 'account';
  const before = useRef(arrivals);
  const [said, setSaid] = useState(false);
  useEffect(() => {
    if (arrivals === before.current) return;
    before.current = arrivals;
    setSaid(elsewhere.current);
    return playMoment();
  }, [arrivals]);
  return (
    <p className="vh" role="status">
      {said && 'You’re signed in.'}
    </p>
  );
}
