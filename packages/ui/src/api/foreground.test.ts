import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchForeground } from './foreground.ts';

describe('watchForeground', () => {
  let doc: EventTarget & { visibilityState: string };
  let win: EventTarget;
  const log: string[] = [];
  const api = { pause: () => log.push('pause'), wake: () => log.push('wake') };
  const show = (state: string) => {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  beforeEach(() => {
    doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    win = new EventTarget();
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', win);
    log.length = 0;
  });
  afterEach(() => vi.unstubAllGlobals());

  it('pauses when hidden and wakes when visible', () => {
    const off = watchForeground(api);
    expect(log).toEqual([]);
    show('hidden');
    show('visible');
    win.dispatchEvent(new Event('pagehide'));
    win.dispatchEvent(new Event('pageshow'));
    expect(log).toEqual(['pause', 'wake', 'pause', 'wake']);
    off();
    show('hidden');
    expect(log).toHaveLength(4);
  });

  it('a network that returns wakes only an app on screen', () => {
    watchForeground(api);
    win.dispatchEvent(new Event('online'));
    show('hidden');
    win.dispatchEvent(new Event('online'));
    expect(log).toEqual(['wake', 'pause']);
  });

  it('pauses an app that starts hidden', () => {
    doc.visibilityState = 'hidden';
    watchForeground(api);
    expect(log).toEqual(['pause']);
  });
});
