import { useSyncExternalStore } from 'react';

/** "Restart when idle" was chosen: the update chip says so until the app restarts or the user cancels. */
let planned = false;
const subs = new Set<() => void>();

export const idleRestart = {
  get: () => planned,
  set(on: boolean) {
    if (planned === on) return;
    planned = on;
    for (const f of subs) f();
  },
  subscribe(f: () => void) {
    subs.add(f);
    return () => {
      subs.delete(f);
    };
  },
};

export const useIdleRestart = () => useSyncExternalStore(idleRestart.subscribe, idleRestart.get);

/**
 * One look at the sessions: restart when none works. The plan is read again after the answer, so a cancel while
 * the question was under way wins.
 */
export async function restartIfIdle(busy: () => Promise<boolean>, restart: () => void): Promise<void> {
  const wait = await busy().catch(() => true);
  if (wait || !idleRestart.get()) return;
  idleRestart.set(false);
  restart();
}
