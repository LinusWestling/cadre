import type { MenuEvent } from '@aieditor/shared';
import { app, dialog } from 'electron';
import { currentWindow, send, uiCanAnswer } from './window.ts';

/**
 * Quit coordination. Quitting stops every session (D14), so it is never silent: the renderer's modal
 * (sh-quit) or a native dialog asks first. This module owns whether the quit is confirmed.
 */

/** True once the user (or a safety net) confirmed: before-quit and window close then let the quit through. */
let quitConfirmed = false;
let lastQuitAsk = 0;
let nativeAsking = false;

export const isQuitConfirmed = (): boolean => quitConfirmed;

/** The quit is decided elsewhere (OS shutdown, updater restart): let it through without asking. */
export function confirmQuit(): void {
  quitConfirmed = true;
}

/** Real quit: the confirm modal already ran (or a safety net skipped it). */
export function quitNow(): void {
  quitConfirmed = true;
  app.quit();
}

/**
 * User asked to quit (menu, window close, dock, Cmd+Q). The renderer owns the "Quit?" modal (sh-quit) and
 * calls `desktopBridge.quit()` on confirm. When the renderer cannot answer (not loaded, crashed,
 * unresponsive, nobody listening) or the user asks again within 3 s (the modal may be stuck behind a
 * busy UI), a native dialog asks instead. Quitting stops every session, so it is never silent: a
 * laggy window once turned an innocent close into a quit that took all running agents with it.
 */
export function requestQuit(): void {
  if (quitConfirmed) {
    quitNow();
    return;
  }
  const win = currentWindow();
  if (!win) {
    quitNow();
    return;
  }
  const now = Date.now();
  const repeated = now - lastQuitAsk < 3000;
  lastQuitAsk = now;
  if (uiCanAnswer() && !repeated) {
    send('desktop:menu', { action: 'quit' } satisfies MenuEvent);
    return;
  }
  if (nativeAsking) return;
  nativeAsking = true;
  void dialog
    .showMessageBox(win, {
      type: 'warning',
      buttons: ['Cancel', 'Quit'],
      defaultId: 0,
      cancelId: 0,
      title: app.name,
      message: `Quit ${app.name}?`,
      detail: 'Running agent sessions, dev servers and remote access stop.',
    })
    .then((r) => {
      if (r.response === 1) quitNow();
    })
    .finally(() => {
      nativeAsking = false;
    });
}

/** Window close button: asks the same question as Quit (closing the last window quits, D14). */
export function guardWindowClose(e: Electron.Event): void {
  if (quitConfirmed) return;
  e.preventDefault();
  requestQuit();
}
