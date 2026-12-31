import type { ApiClient } from './client.ts';

/** Tell the client when the window is back on screen or the network returned (a laptop that slept). */
export function watchForeground(api: Pick<ApiClient, 'wake'>): () => void {
  const wake = () => {
    if (document.visibilityState !== 'hidden') api.wake();
  };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('pageshow', wake);
  window.addEventListener('online', wake);
  return () => {
    document.removeEventListener('visibilitychange', wake);
    window.removeEventListener('pageshow', wake);
    window.removeEventListener('online', wake);
  };
}
