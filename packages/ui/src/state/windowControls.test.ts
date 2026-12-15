import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { overlayColors, shellKind, type WindowControlsEnv, watchWindowControls } from './windowControls.ts';

/** What a theme of a stylesheet like tokens.css gives the native buttons; null when its block lacks a token. */
function themeColors(css: string, theme: string) {
  const start = css.indexOf(`html[data-theme=${theme}]{`);
  if (start < 0) return null;
  const block = css.slice(start, css.indexOf('}', start));
  const token = (name: string) => block.match(new RegExp(`${name}:([^;]+)`))?.[1] ?? '';
  return overlayColors(token('--top-bg'), token('--text-2'));
}

describe('shellKind (data-shell on <html>)', () => {
  it('macOS keeps its own value; Windows and Linux get the overlay; a browser or phone gets none', () => {
    expect(shellKind('darwin')).toBe('mac');
    expect(shellKind('win32')).toBe('overlay');
    expect(shellKind('linux')).toBe('overlay');
    expect(shellKind('freebsd')).toBeUndefined();
    expect(shellKind(undefined)).toBeUndefined();
  });
});

describe('overlayColors (native window buttons on Windows and Linux)', () => {
  it('lets the top bar show through and takes the icon colour for the symbols', () => {
    expect(overlayColors('#08090d', '#a1aaba')).toEqual({ color: '#08090d00', symbolColor: '#a1aaba' });
    // Computed custom properties keep the stylesheet's own spacing.
    expect(overlayColors(' #f0f1f4 ', ' #4f5576')).toEqual({ color: '#f0f1f400', symbolColor: '#4f5576' });
  });

  it('sends nothing when a token is not a plain hex colour', () => {
    expect(overlayColors('', '#a1aaba')).toBeNull();
    expect(overlayColors('linear-gradient(160deg,#f5f6f8,#e6e8ed)', '#4f5576')).toBeNull();
    expect(overlayColors('#08090d', 'oklch(.9 .1 179)')).toBeNull();
    expect(overlayColors('#fff', '#000')).toBeNull();
  });

  it('both themes define the two tokens as plain hex, so there is always something to send', () => {
    const css = readFileSync(new URL('../design/tokens.css', import.meta.url), 'utf8');
    for (const theme of ['dark', 'light']) expect(themeColors(css, theme), theme).not.toBeNull();
  });

  it("looks for a theme's tokens in its own block only", () => {
    const light = 'html[data-theme=light]{--top-bg:#f0f1f4;--text-2:#4f5576;}';
    // Dark lost its `--top-bg`: light's, further down the stylesheet, does not stand in for it.
    const css = `html[data-theme=dark]{--text-2:#a1aaba;}\n${light}`;
    expect(themeColors(css, 'dark')).toBeNull();
    expect(themeColors(css, 'light')).toEqual({ color: '#f0f1f400', symbolColor: '#4f5576' });
    expect(themeColors(light, 'dark')).toBeNull();
  });
});

describe('watchWindowControls (the native buttons follow the theme)', () => {
  const DARK = { background: '#08090d', symbol: '#a1aaba' };
  const LIGHT = { background: '#f0f1f4', symbol: '#4f5576' };

  /** A page whose theme the test changes, and a bridge that records what it is sent. */
  const page = (platform = 'win32') => {
    const sent: unknown[] = [];
    const watchers = new Set<() => void>();
    const state = { tokens: DARK };
    const env: WindowControlsEnv = {
      bridge: { platform, setTitleBarOverlay: (colors) => void sent.push(colors) },
      tokens: () => state.tokens,
      observe: (changed) => {
        watchers.add(changed);
        return () => void watchers.delete(changed);
      },
    };
    /** The theme (or an attribute that does not change the two tokens) changed on <html>. */
    const change = (tokens = state.tokens) => {
      state.tokens = tokens;
      for (const w of [...watchers]) w();
    };
    return { env, sent, watchers, change };
  };

  it('sends the colours at once, and again when the theme changes', () => {
    const { env, sent, change } = page();
    watchWindowControls(env);
    expect(sent).toEqual([{ color: '#08090d00', symbolColor: '#a1aaba' }]);
    change(LIGHT);
    expect(sent).toEqual([
      { color: '#08090d00', symbolColor: '#a1aaba' },
      { color: '#f0f1f400', symbolColor: '#4f5576' },
    ]);
  });

  it('sends nothing twice for a change that leaves the colours as they were', () => {
    const { env, sent, change } = page('linux');
    watchWindowControls(env);
    change();
    change({ ...DARK });
    expect(sent).toHaveLength(1);
    // Tokens that are no plain colours for a moment: nothing is sent, and the same theme after is not news.
    change({ background: '', symbol: '' });
    change(DARK);
    expect(sent).toHaveLength(1);
  });

  it('stops watching when disposed', () => {
    const { env, sent, watchers, change } = page();
    const stop = watchWindowControls(env);
    expect(watchers.size).toBe(1);
    stop();
    expect(watchers.size).toBe(0);
    change(LIGHT);
    expect(sent).toHaveLength(1);
  });

  it('does nothing on macOS or without the desktop bridge', () => {
    const mac = page('darwin');
    watchWindowControls(mac.env)();
    expect(mac.sent).toEqual([]);
    expect(mac.watchers.size).toBe(0);
    const observe = vi.fn(() => () => {});
    watchWindowControls({ bridge: undefined, tokens: () => DARK, observe })();
    expect(observe).not.toHaveBeenCalled();
  });
});
