import type { DesktopBridge } from '@aieditor/shared';

export type { DesktopBridge, UpdateEvent } from '@aieditor/shared';

/** Bridge exposed by the Electron preload (apps/desktop/src/preload.cts). Absent in a browser or on the phone. */
export const desktop: DesktopBridge | undefined = (
  globalThis.window as (Window & { desktopBridge?: DesktopBridge }) | undefined
)?.desktopBridge;

/** macOS (the desktop app's own platform, or a Mac browser): shortcuts show ⌘ there and Ctrl elsewhere. */
export const isMac: boolean = desktop?.platform
  ? desktop.platform === 'darwin'
  : /Mac/.test(globalThis.navigator?.platform ?? '');

/** A shortcut hint for the platform: `hint(',')` → "⌘," on macOS, "Ctrl ," elsewhere. */
export const hint = (key: string): string => (isMac ? `⌘${key}` : `Ctrl ${key}`);
