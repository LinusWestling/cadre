import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bringForward } from './forward.ts';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** `allows`: the system gives the window the focus when it asks. */
function desk({ focused = false, minimized = false, allows = true } = {}) {
  const did: string[] = [];
  let onFocus = () => {};
  let gone = false;
  const window = {
    isDestroyed: () => gone,
    isFocused: () => focused,
    isMinimized: () => minimized,
    restore: () => void did.push('restore'),
    show: () => void did.push('show'),
    focus: () => {
      did.push('focus');
      focused = allows;
    },
    flashFrame: (on: boolean) => void did.push(on ? 'flash' : 'calm'),
    once: (_: string, then: () => void) => {
      onFocus = then;
    },
  };
  const app = {
    focus: () => void did.push('app'),
    dock: { bounce: (type?: string) => did.push(`bounce ${type}`) },
  };
  return {
    did,
    come: (platform: NodeJS.Platform) =>
      bringForward(window as unknown as Parameters<typeof bringForward>[0], app, platform),
    open: () => onFocus(),
    destroy: () => {
      gone = true;
    },
  };
}

it.each(['darwin', 'win32', 'linux'] as const)('leaves a window in front alone on %s', (platform) => {
  const d = desk({ focused: true });
  d.come(platform);
  vi.runAllTimers();
  expect(d.did).toEqual([]);
});

it('comes up from the Dock, and the icon stays quiet when the system allows it', () => {
  const d = desk({ minimized: true });
  d.come('darwin');
  vi.runAllTimers();
  expect(d.did).toEqual(['restore', 'show', 'app', 'focus']);
});

it('asks once in the Dock when macOS keeps the window back', () => {
  const d = desk({ allows: false });
  d.come('darwin');
  vi.runAllTimers();
  expect(d.did).toEqual(['show', 'app', 'focus', 'bounce informational']);
});

it.each(['win32', 'linux'] as const)(
  'lights the taskbar button on %s until somebody opens it',
  (platform) => {
    const d = desk({ allows: false });
    d.come(platform);
    vi.runAllTimers();
    expect(d.did).toEqual(['show', 'focus', 'flash']);
    d.open();
    expect(d.did.at(-1)).toBe('calm');
  },
);

it('asks nothing of a window that closed meanwhile', () => {
  const d = desk({ allows: false });
  d.come('darwin');
  d.destroy();
  vi.runAllTimers();
  expect(d.did).toEqual(['show', 'app', 'focus']);
});
