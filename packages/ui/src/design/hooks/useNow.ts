import { useEffect, useState } from 'react';

/** Run `tick` now and every `ms` while the page is on screen, and at once when it comes back. */
export function tickWhileVisible(ms: number, tick: () => void): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const sync = () => {
    clearInterval(timer);
    if (document.visibilityState === 'hidden') return;
    tick();
    timer = setInterval(tick, ms);
  };
  sync();
  document.addEventListener('visibilitychange', sync);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', sync);
  };
}

/** The current time, refreshed every `ms` while `active` and on screen (countdowns, "3 min ago"). */
export function useNow(ms: number, active = true): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => (active ? tickWhileVisible(ms, () => setNow(Date.now())) : undefined), [ms, active]);
  return now;
}
