import { afterEach, expect, it, vi } from 'vitest';
import { getOverlays, overlays } from './overlays.ts';

afterEach(() => {
  overlays.closeSettings();
  vi.unstubAllGlobals();
});

it('expands prompts only on the editing shortcut and keeps reviews at the top of Skills & guidance', () => {
  const location = new URL('http://localhost/?settings=faq');
  vi.stubGlobal('window', {
    location,
    history: {
      pushState: (_state: unknown, _title: string, url: URL) => {
        location.href = url.href;
      },
    },
  });
  overlays.openPrompts();
  expect(location.search).toBe('?settings=knowledge');
  expect(getOverlays()).toMatchObject({ settings: 'knowledge', expandPrompts: true, pairing: false });
  overlays.openSettings('faq');
  overlays.openSettings('knowledge');
  expect(getOverlays()).toMatchObject({ settings: 'knowledge', expandPrompts: false });
  overlays.openPairing();
  expect(getOverlays()).toMatchObject({ settings: 'remote', expandPrompts: false, pairing: true });
});
