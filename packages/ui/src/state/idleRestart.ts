import { useSyncExternalStore } from 'react';

/** "Restart when idle" was chosen: the update chip says so until the app restarts or the user cancels. */
let planned = false;
/** Counts the changes, so a look that began under an earlier plan does not act for this one. */
let plan = 0;
const subs = new Set<() => void>();

export const idleRestart = {
  get: () => planned,
  set(on: boolean) {
    if (planned === on) return;
    planned = on;
    plan++;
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
 * One look at the sessions: restart when none works. The plan must still be the same one after the answer: a
 * cancel while the question was under way wins, also when it was chosen again since.
 */
export async function restartIfIdle(busy: () => Promise<boolean>, restart: () => void): Promise<void> {
  const asked = plan;
  const wait = await busy().catch(() => true);
  if (wait || !planned || asked !== plan) return;
  idleRestart.set(false);
  restart();
}
