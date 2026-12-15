import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { overlayColors, shellKind } from './windowControls.ts';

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
    for (const theme of ['dark', 'light']) {
      const block = css.slice(css.indexOf(`html[data-theme=${theme}]{`));
      const token = (name: string) => block.match(new RegExp(`${name}:([^;]+);`))?.[1] ?? '';
      expect(overlayColors(token('--top-bg'), token('--text-2')), theme).not.toBeNull();
    }
  });
});
