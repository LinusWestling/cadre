const WINDOW_MS = 60_000;
const MAX_RELOADS = 3;

/**
 * Whether to load the UI again after its process ended: always, unless it keeps ending (3 times in a minute).
 * A window left without its process is only a black rectangle, while the sessions in the daemon carry on.
 */
export function createWindowRecovery(now: () => number = Date.now) {
  let reloads: number[] = [];
  return (reason: string): 'reload' | 'give-up' | 'ignore' => {
    if (reason === 'clean-exit') return 'ignore';
    const at = now();
    reloads = reloads.filter((t) => at - t < WINDOW_MS);
    if (reloads.length >= MAX_RELOADS) return 'give-up';
    reloads.push(at);
    return 'reload';
  };
}
