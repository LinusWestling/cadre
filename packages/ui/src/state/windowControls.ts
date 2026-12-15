import type { TitleBarOverlayColors } from '@aieditor/shared';
import { desktop } from './desktop.ts';

/**
 * `data-shell` on <html>: how the desktop window's own buttons sit on the top bar (design/app.css).
 * `mac`: traffic lights over its left end. `overlay`: the native minimize / maximize / close buttons drawn
 * over it by Windows and Linux (the platforms of `hasControlsOverlay` in apps/desktop/src/chrome.ts).
 * Nothing in a browser or on a phone, where no platform is given.
 */
export function shellKind(platform: string | undefined): 'mac' | 'overlay' | undefined {
  if (platform === 'darwin') return 'mac';
  return platform === 'win32' || platform === 'linux' ? 'overlay' : undefined;
}

const HEX = /^#[0-9a-f]{6}$/i;

/**
 * Colours for the native minimize / maximize / close buttons that Windows and Linux draw over the top
 * bar's right end, from two tokens of the current theme (tokens.css): `--top-bg`, the bar's background,
 * and the colour of its icon buttons. The background goes out fully transparent, so the bar itself shows
 * through (the light theme's is a gradient no single colour matches); its hue is still the token's, for a
 * platform that ignores the alpha. Null when a token is not plain `#rrggbb`: the buttons keep their colours.
 */
export function overlayColors(background: string, symbol: string): TitleBarOverlayColors | null {
  const bg = background.trim();
  const fg = symbol.trim();
  if (!HEX.test(bg) || !HEX.test(fg)) return null;
  return { color: `${bg}00`, symbolColor: fg };
}

/**
 * Keep the native window buttons in the UI's theme: now, and whenever the theme or accent changes
 * (`data-theme`, `data-accent` and the accent custom properties on <html>). Does nothing without the
 * desktop bridge (browser, phone) and on macOS, whose traffic lights are not ours to colour.
 * Main checks what it is sent (`parseOverlayColors` in apps/desktop/src/chrome.ts).
 */
export function watchWindowControls(): () => void {
  const bridge = desktop;
  if (!bridge?.setTitleBarOverlay || shellKind(bridge.platform) !== 'overlay') return () => {};
  const root = document.documentElement;
  let last = '';
  const sync = () => {
    const css = getComputedStyle(root);
    const colors = overlayColors(css.getPropertyValue('--top-bg'), css.getPropertyValue('--text-2'));
    const key = JSON.stringify(colors);
    if (!colors || key === last) return;
    last = key;
    bridge.setTitleBarOverlay(colors);
  };
  sync();
  const mo = new MutationObserver(sync);
  mo.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-accent', 'style'] });
  return () => mo.disconnect();
}
