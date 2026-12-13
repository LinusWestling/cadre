import { useEffect, useState } from 'react';
import { desktop, type UpdateEvent } from './desktop.ts';

const IDLE: UpdateEvent = { state: 'none' };

/**
 * Update state from the Electron updater (sh-update). In a browser or on the phone there is none.
 * QA: on a loopback origin, `?simulateUpdate=0.2.0` shows the "Update ready" state so the prompt can be clicked
 * without a feed; `?simulateUpdate=error` shows the calm "download from GitHub Releases" state.
 */
export function useUpdate(): UpdateEvent {
  const [ev, setEv] = useState<UpdateEvent>(() => {
    const sim = new URLSearchParams(location.search).get('simulateUpdate');
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
    if (sim === 'error' && loopback)
      return {
        state: 'error',
        error: 'HttpError: 404',
        releasesUrl: 'https://github.com/example/example/releases',
      };
    return sim && loopback
      ? {
          state: 'downloaded',
          version: sim,
          notes: [
            {
              version: sim,
              note: '- Usage strip shows reset countdowns\n- Faster diff rendering for large files\n- Fix: terminal drawer lost focus after ⌃`',
            },
          ],
          releasesUrl: 'https://github.com/example/example/releases',
        }
      : IDLE;
  });
  useEffect(() => desktop?.onUpdate?.(setEv), []);
  return ev;
}
