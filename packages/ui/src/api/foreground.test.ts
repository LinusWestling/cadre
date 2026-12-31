import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchForeground } from './foreground.ts';

describe('watchForeground', () => {
  let doc: EventTarget & { visibilityState: string };
  let win: EventTarget;
  let wakes = 0;
  const api = { wake: () => wakes++ };
  const show = (state: string) => {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  beforeEach(() => {
    doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    win = new EventTarget();
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', win);
    wakes = 0;
  });
  afterEach(() => vi.unstubAllGlobals());

  it('wakes when the window is visible again, until unmounted', () => {
    const off = watchForeground(api);
    show('hidden');
    expect(wakes).toBe(0);
    show('visible');
    win.dispatchEvent(new Event('pageshow'));
    expect(wakes).toBe(2);
    off();
    show('visible');
    expect(wakes).toBe(2);
  });

  it('a network that returns wakes only a window on screen', () => {
    watchForeground(api);
    win.dispatchEvent(new Event('online'));
    show('hidden');
    win.dispatchEvent(new Event('online'));
    expect(wakes).toBe(1);
  });
});
