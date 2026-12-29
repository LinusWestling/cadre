import { afterEach, expect, it, vi } from 'vitest';
import { themeObserver } from '../../test/support/themeObserver.ts';
import { desktop } from './desktop.ts';
import { watchWindowControls } from './windowControls.ts';

vi.mock('./desktop.ts', () => ({ desktop: { platform: 'win32', setTitleBarOverlay: vi.fn() } }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each(['data-base', 'data-skin'])('updates the native buttons on %s until disposed', (attribute) => {
  const notify = themeObserver();
  let bg = '#000000';
  vi.stubGlobal('getComputedStyle', () => ({
    getPropertyValue: (key: string) => (key === '--top-bg' ? bg : '#ffffff'),
  }));
  const stop = watchWindowControls();
  bg = '#121212';
  notify(attribute);
  expect(desktop?.setTitleBarOverlay).toHaveBeenLastCalledWith({
    color: '#12121200',
    symbolColor: '#ffffff',
  });
  stop();
  bg = '#888888';
  notify(attribute);
  expect(desktop?.setTitleBarOverlay).toHaveBeenCalledTimes(2);
});
