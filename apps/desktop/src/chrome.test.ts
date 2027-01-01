import { describe, expect, it } from 'vitest';
import {
  hasControlsOverlay,
  INITIAL_OVERLAY,
  LIGHT_WINDOW_BACKGROUND,
  parseOverlayColors,
  TITLE_BAR_HEIGHT,
  WINDOW_BACKGROUND,
  windowChrome,
} from './chrome.ts';

describe('windowChrome', () => {
  it('macOS is unchanged: hidden-inset title bar with the traffic lights in the top bar', () => {
    expect(windowChrome('darwin')).toEqual({
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 16, y: 19 },
    });
    expect(hasControlsOverlay('darwin')).toBe(false);
  });

  it.each(['win32', 'linux'] as const)(
    '%s: no title bar (so no menu bar either), native buttons over the top bar',
    (os) => {
      const chrome = windowChrome(os);
      expect(chrome.titleBarStyle).toBe('hidden');
      expect(chrome.titleBarOverlay).toEqual({ ...INITIAL_OVERLAY, height: TITLE_BAR_HEIGHT });
      // The menu bar is gone because the window has no frame, not because it is auto-hidden:
      // an auto-hidden one comes back when Alt is pressed.
      expect(chrome).not.toHaveProperty('autoHideMenuBar');
      expect(chrome).not.toHaveProperty('trafficLightPosition');
      expect(hasControlsOverlay(os)).toBe(true);
    },
  );

  it('any other platform keeps the OS frame and hides the menu bar', () => {
    expect(windowChrome('freebsd')).toEqual({ titleBarStyle: 'default', autoHideMenuBar: true });
    expect(hasControlsOverlay('freebsd')).toBe(false);
  });

  it('uses light native window controls on an existing light appearance', () => {
    expect(windowChrome('win32', false).titleBarOverlay).toEqual({
      color: `${LIGHT_WINDOW_BACKGROUND}00`,
      symbolColor: '#4b4d52',
      height: TITLE_BAR_HEIGHT,
    });
  });

  it('the first overlay paints nothing over the window background and passes its own check', () => {
    expect(INITIAL_OVERLAY.color).toBe(`${WINDOW_BACKGROUND}00`);
    expect(parseOverlayColors(INITIAL_OVERLAY)).toEqual(INITIAL_OVERLAY);
  });
});

describe('parseOverlayColors (renderer payload)', () => {
  it('accepts two hex colours, with or without alpha', () => {
    expect(parseOverlayColors({ color: '#08090d00', symbolColor: '#A1AABA' })).toEqual({
      color: '#08090d00',
      symbolColor: '#A1AABA',
    });
  });

  it('keeps only the two colours', () => {
    expect(parseOverlayColors({ color: '#ffffff', symbolColor: '#000000', height: 4000 })).toEqual({
      color: '#ffffff',
      symbolColor: '#000000',
    });
  });

  it.each([
    undefined,
    null,
    'red',
    42,
    [],
    {},
    { color: '#fff', symbolColor: '#000000' },
    { color: '#ffffff' },
    { color: '#ffffff', symbolColor: 'red' },
    { color: '#ffffff', symbolColor: 'rgb(0,0,0)' },
    { color: '#ffffff; background:url(x)', symbolColor: '#000000' },
    { color: '#ffffff', symbolColor: 7 },
    { color: ['#ffffff'], symbolColor: '#000000' },
  ])('drops %j', (payload) => {
    expect(parseOverlayColors(payload)).toBeNull();
  });
});
