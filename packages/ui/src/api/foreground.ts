import type { ApiClient } from './client.ts';

/**
 * Tell the client when the app leaves the screen and when it is back or the network returned. `pagehide` and
 * `pageshow` cover a page that is put away without a visibility change.
 */
export function watchForeground(api: Pick<ApiClient, 'pause' | 'wake'>): () => void {
  const hidden = () => document.visibilityState === 'hidden';
  const pause = () => api.pause();
  const wake = () => {
    if (!hidden()) api.wake();
  };
  const onVisibility = () => (hidden() ? pause() : wake());
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', pause);
  window.addEventListener('pageshow', wake);
  window.addEventListener('online', wake);
  if (hidden()) pause();
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', pause);
    window.removeEventListener('pageshow', wake);
    window.removeEventListener('online', wake);
  };
}
