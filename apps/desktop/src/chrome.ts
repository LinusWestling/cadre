import type { TitleBarOverlayColors } from '@aieditor/shared';
import type { BrowserWindowConstructorOptions } from 'electron';

/**
 * Window chrome per platform: the app's own top bar is the title bar everywhere. Pure, no Electron at
 * run time, so every platform's choice is unit-tested on any computer.
 *
 * macOS: hidden-inset title bar, traffic lights over the bar's left end.
 * Windows and Linux: no title bar and the native minimize / maximize / close buttons drawn over the bar's
 * right end (Window Controls Overlay), in colours the UI sends for its theme. A window without a title
 * bar never shows a menu bar, and Alt cannot bring one up (Electron creates none for a frameless window),
 * while the application menu's accelerators stay registered: menu.ts keeps installing it for those.
 */

/** The UI's top bar: `.top{height:52px}` in packages/ui/src/design/components.css. */
export const TITLE_BAR_HEIGHT = 52;

/**
 * Before the UI has reported its theme: nothing painted behind the buttons (the window background shows,
 * `WINDOW_BACKGROUND` until the page paints) and symbols that read on it. The UI replaces it on load.
 */
export const INITIAL_OVERLAY: TitleBarOverlayColors = { color: '#08090d00', symbolColor: '#a1aaba' };

/** The window's colour until the UI has painted. */
export const WINDOW_BACKGROUND = '#08090d';
export const LIGHT_WINDOW_BACKGROUND = '#f5f6f8';

/** Platforms whose window gets the native buttons as an overlay (and where `setTitleBarOverlay` exists). */
export const hasControlsOverlay = (platform: NodeJS.Platform): boolean =>
  platform === 'win32' || platform === 'linux';

export type WindowChrome = Pick<
  BrowserWindowConstructorOptions,
  'titleBarStyle' | 'trafficLightPosition' | 'titleBarOverlay' | 'autoHideMenuBar'
>;

export function windowChrome(platform: NodeJS.Platform, dark = true): WindowChrome {
  if (platform === 'darwin') return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 19 } };
  if (hasControlsOverlay(platform)) {
    const overlay = dark
      ? INITIAL_OVERLAY
      : { color: `${LIGHT_WINDOW_BACKGROUND}00`, symbolColor: '#4b4d52' };
    return { titleBarStyle: 'hidden', titleBarOverlay: { ...overlay, height: TITLE_BAR_HEIGHT } };
  }
  // Anything else keeps the OS frame (no overlay to put buttons back), with the menu bar out of sight.
  return { titleBarStyle: 'default', autoHideMenuBar: true };
}

const HEX = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i;

/**
 * The renderer's `desktop:titleBarOverlay` payload, checked before it reaches a native call: two hex
 * colours (`#rrggbb` or `#rrggbbaa`) and nothing else. Anything different is dropped.
 */
export function parseOverlayColors(payload: unknown): TitleBarOverlayColors | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const { color, symbolColor } = payload as Record<string, unknown>;
  if (typeof color !== 'string' || typeof symbolColor !== 'string') return null;
  if (!HEX.test(color) || !HEX.test(symbolColor)) return null;
  return { color, symbolColor };
}
