import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onNewSession, onSessionSelect, requestNewSession, selectSession } from './reviewLink.ts';

// The channel only needs a `window` that takes events: Node's own EventTarget stands in for it.
beforeEach(() => vi.stubGlobal('window', new EventTarget()));
afterEach(() => {
  onSessionSelect(() => {})();
  onNewSession(() => {})();
  vi.unstubAllGlobals();
});

describe('selectSession (any screen → a session on the Agent tab)', () => {
  it('keeps a request made while the tab is hidden and hands it out once', () => {
    selectSession('s1');
    const got = vi.fn();
    onSessionSelect(got)();
    onSessionSelect(got)();
    expect(got.mock.calls).toEqual([['s1']]);
  });

  it('keeps only the latest request', () => {
    selectSession('s1');
    selectSession('s2');
    const got = vi.fn();
    onSessionSelect(got)();
    expect(got.mock.calls).toEqual([['s2']]);
  });

  it('tells a listening tab at once, and not again when it is shown later', () => {
    const got = vi.fn();
    const off = onSessionSelect(got);
    selectSession('s3');
    off();
    onSessionSelect(got)();
    expect(got.mock.calls).toEqual([['s3']]);
  });
});

it('keeps a new session request for a hidden Agent tab, apart from a session to open', () => {
  const draft = vi.fn();
  const select = vi.fn();
  requestNewSession();
  onSessionSelect(select)();
  onNewSession(draft)();
  onNewSession(draft)();
  expect(draft).toHaveBeenCalledTimes(1);
  expect(select).not.toHaveBeenCalled();
});
