/** Keep the renderer only through the 300 ms grid collapse. Reopening cancels disposal.
 * The daemon owns the PTY and keeps running after the view is released. */
export function releaseAfterClose(reduced: boolean, release: () => void) {
  if (reduced) {
    release();
    return;
  }
  const timer = setTimeout(release, 320);
  return () => clearTimeout(timer);
}
