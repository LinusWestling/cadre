import { afterEach, expect, it, vi } from 'vitest';
import { themeObserver } from '../../../test/support/themeObserver.ts';
import { watchTerminalTheme } from './XtermView.tsx';

vi.mock('@xterm/xterm', () => ({ Terminal: class {} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {} }));

afterEach(() => vi.unstubAllGlobals());

it.each(['data-skin', 'data-base', 'data-accent'])(
  'refreshes the terminal palette on %s until disposed',
  (attribute) => {
    const notify = themeObserver();
    const options = { theme: { cursor: '#ffffff' } };
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '#123456' }));
    const observer = watchTerminalTheme(options);
    notify(attribute);
    expect(options.theme.cursor).toBe('#123456');
    observer.disconnect();
    options.theme.cursor = '#ffffff';
    notify(attribute);
    expect(options.theme.cursor).toBe('#ffffff');
  },
);
