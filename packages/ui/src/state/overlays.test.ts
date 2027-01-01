import { afterEach, expect, it, vi } from 'vitest';
import { getOverlays, overlays } from './overlays.ts';

afterEach(() => {
  overlays.closeSettings();
  vi.unstubAllGlobals();
});

it('opens pairing only on its own shortcut', () => {
  const location = new URL('http://localhost/?settings=agents');
  vi.stubGlobal('window', {
    location,
    history: {
      pushState: (_state: unknown, _title: string, url: URL) => {
        location.href = url.href;
      },
    },
  });
  overlays.openPairing();
  expect(location.search).toBe('?settings=remote');
  expect(getOverlays()).toMatchObject({ settings: 'remote', pairing: true });
  overlays.openSettings('knowledge');
  overlays.openSettings('remote');
  expect(getOverlays()).toMatchObject({ settings: 'remote', pairing: false });
});
