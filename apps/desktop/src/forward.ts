import type { App, BrowserWindow } from 'electron';

/** How long the system gets to bring the window forward before its icon asks. */
const ANSWER_MS = 500;

/**
 * Brings the window to the front. Each system may keep it back while the person works in another app. Then the icon asks
 * for attention: one bounce in the Dock, or a lit taskbar button until the window has the focus.
 */
export function bringForward(
  window: Pick<
    BrowserWindow,
    'isDestroyed' | 'isFocused' | 'isMinimized' | 'restore' | 'show' | 'focus' | 'flashFrame' | 'once'
  >,
  app: { focus: App['focus']; dock?: Pick<Electron.Dock, 'bounce'> | undefined },
  platform: NodeJS.Platform,
): void {
  if (window.isFocused()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  if (platform === 'darwin') app.focus({ steal: true });
  window.focus();
  setTimeout(() => {
    if (window.isDestroyed() || window.isFocused()) return;
    if (platform === 'darwin') {
      app.dock?.bounce('informational');
      return;
    }
    window.flashFrame(true);
    window.once('focus', () => window.flashFrame(false));
  }, ANSWER_MS);
}
