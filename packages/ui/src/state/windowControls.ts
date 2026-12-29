import type { TitleBarOverlayColors } from '@aieditor/shared';
import { type DesktopBridge, desktop } from './desktop.ts';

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

/** What `watchWindowControls` works with: the page and the desktop bridge, or stand-ins for them in a test. */
export interface WindowControlsEnv {
  bridge: Pick<DesktopBridge, 'platform' | 'setTitleBarOverlay'> | undefined;
  /** The current theme's `--top-bg` and `--text-2`, as computed now. */
  tokens: () => { background: string; symbol: string };
  /** Call `changed` whenever the theme or accent changes; returns how to stop. */
  observe: (changed: () => void) => () => void;
}

const pageEnv = (): WindowControlsEnv => ({
  bridge: desktop,
  tokens: () => {
    const css = getComputedStyle(document.documentElement);
    return { background: css.getPropertyValue('--top-bg'), symbol: css.getPropertyValue('--text-2') };
  },
  observe: (changed) => {
    const mo = new MutationObserver(changed);
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-skin', 'data-base', 'data-accent', 'style'],
    });
    return () => mo.disconnect();
  },
});

/**
 * Keep the native window buttons in the UI's theme: now, and whenever the theme or accent changes
 * (`data-theme`, `data-accent` and the accent custom properties on <html>). Does nothing without the
 * desktop bridge (browser, phone) and on macOS, whose traffic lights are not ours to colour.
 * Main checks what it is sent (`parseOverlayColors` in apps/desktop/src/chrome.ts).
 */
export function watchWindowControls(env: WindowControlsEnv = pageEnv()): () => void {
  const { bridge } = env;
  if (!bridge?.setTitleBarOverlay || shellKind(bridge.platform) !== 'overlay') return () => {};
  let last = '';
  const sync = () => {
    const { background, symbol } = env.tokens();
    const colors = overlayColors(background, symbol);
    const key = JSON.stringify(colors);
    if (!colors || key === last) return;
    last = key;
    bridge.setTitleBarOverlay(colors);
  };
  sync();
  return env.observe(sync);
}
