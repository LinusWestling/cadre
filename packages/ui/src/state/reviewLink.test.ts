import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SELECT_SESSION, selectSession, takeSessionSelect } from './reviewLink.ts';

// The channel only needs a `window` that takes events: Node's own EventTarget stands in for it.
beforeEach(() => vi.stubGlobal('window', new EventTarget()));
afterEach(() => {
  takeSessionSelect();
  vi.unstubAllGlobals();
});

describe('selectSession (any screen → a session on the Agent tab)', () => {
  it('keeps a request made before anything listens, for the tab to take when it is shown', () => {
    // The Agent tab is hidden or not mounted: an event alone would be lost.
    selectSession('s1');
    expect(takeSessionSelect()).toBe('s1');
  });

  it('hands a request out once', () => {
    selectSession('s1');
    expect(takeSessionSelect()).toBe('s1');
    expect(takeSessionSelect()).toBeNull();
  });

  it('keeps only the latest request', () => {
    selectSession('s1');
    selectSession('s2');
    expect(takeSessionSelect()).toBe('s2');
    expect(takeSessionSelect()).toBeNull();
  });

  it('also tells a tab that is listening, which takes the request so it is not opened again later', () => {
    const got: Array<string | null> = [];
    const on = (e: Event) => got.push(takeSessionSelect() ?? (e as CustomEvent<string>).detail);
    window.addEventListener(SELECT_SESSION, on);
    selectSession('s3');
    window.removeEventListener(SELECT_SESSION, on);
    expect(got).toEqual(['s3']);
    expect(takeSessionSelect()).toBeNull();
  });
});
