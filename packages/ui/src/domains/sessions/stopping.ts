import { useEffect, useState, useSyncExternalStore } from 'react';

/** A stop the agent took but did not act on (or whose next queued message already runs) can be asked again. */
export const STOP_AGAIN_MS = 5000;

/** Which session was told to stop. One press at a time; a press in another chat is another stop. */
export function createStopper() {
  let asked: { id: string } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const subs = new Set<() => void>();
  const set = (next: typeof asked) => {
    clearTimeout(timer);
    asked = next;
    for (const f of subs) f();
  };
  return {
    asked: () => asked?.id,
    subscribe(f: () => void) {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    /** The session no longer works, or the chat is gone. */
    clear: () => {
      if (asked) set(null);
    },
    /** `cancel` resolves false when the stop did not go through: the button is back at once. */
    async press(id: string, cancel: () => Promise<boolean>) {
      if (asked?.id === id) return;
      const mine = { id };
      set(mine);
      const ok = await cancel();
      if (asked !== mine) return;
      if (!ok) return set(null);
      timer = setTimeout(() => set(null), STOP_AGAIN_MS);
    },
  };
}

/** The Stop button's state: `stopping` from the press until the session no longer works. */
export function useStopping(sessionId: string, working: boolean, cancel: () => Promise<boolean>) {
  const [stopper] = useState(createStopper);
  const asked = useSyncExternalStore(stopper.subscribe, stopper.asked);
  useEffect(() => {
    if (!working) stopper.clear();
  }, [working, stopper]);
  useEffect(() => stopper.clear, [stopper]);
  return { stopping: working && asked === sessionId, stop: () => void stopper.press(sessionId, cancel) };
}
