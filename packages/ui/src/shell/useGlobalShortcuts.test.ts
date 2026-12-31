import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getOverlays, overlays } from '../state/overlays.ts';
import { onNewSession } from '../state/reviewLink.ts';
import { useGlobalShortcuts } from './useGlobalShortcuts.ts';

const setTab = vi.hoisted(() => vi.fn());
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useEffect: (run: () => void) => run(),
}));
vi.mock('../state/app.tsx', () => ({ useApp: () => ({ setTab }) }));

beforeEach(() => {
  const location = new URL('http://localhost/');
  const history = { pushState: (_: unknown, _title: string, url: URL) => (location.href = url.href) };
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location, history }));
  setTab.mockClear();
});
afterEach(() => {
  overlays.closeSettings();
  vi.unstubAllGlobals();
});
const press = (key: string) =>
  window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key, metaKey: true }));

it('opens a new session with ⌘N from Settings or another tab, once the hidden Agent tab is back', () => {
  useGlobalShortcuts(false);
  overlays.openSettings();
  press('n');
  expect(getOverlays().settings).toBeNull();
  expect(setTab).toHaveBeenCalledWith('agent');
  const draft = vi.fn();
  onNewSession(draft)();
  expect(draft).toHaveBeenCalledTimes(1);
});

it('starts no session with ⌘N during first setup, and leaves ⌘K alone', () => {
  useGlobalShortcuts(true);
  press('n');
  expect(press('k')).toBe(true);
  const draft = vi.fn();
  onNewSession(draft)();
  expect(draft).not.toHaveBeenCalled();
  expect(setTab).not.toHaveBeenCalled();
});
