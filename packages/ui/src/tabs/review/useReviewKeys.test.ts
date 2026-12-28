import { afterEach, expect, it, vi } from 'vitest';
import { type ReviewKeyState, useReviewKeys } from './useReviewKeys.ts';

vi.mock('react', () => ({
  useRef: (current: unknown) => ({ current }),
  useEffect: (run: () => void) => run(),
}));
vi.mock('react-dom', () => ({ flushSync: (run: () => void) => run() }));
afterEach(() => vi.unstubAllGlobals());

it.each([
  ['c', 'commit-message'],
  ['/', 'file-filter'],
])('reveals the sidebar before %s takes focus', (key, testId) => {
  const events: string[] = [];
  const listener = vi.fn();
  vi.stubGlobal('window', { addEventListener: listener });
  vi.stubGlobal('document', {
    querySelector: (s: string) =>
      s === `[data-testid=${testId}]` ? { focus: () => events.push('focus') } : null,
  });
  useReviewKeys({
    active: true,
    revealSidebar: () => {
      events.push('show');
    },
  } as ReviewKeyState);
  const keydown = listener.mock.calls.find(([type]) => type === 'keydown')?.[1];
  keydown({ key, preventDefault: vi.fn() });
  expect(events).toEqual(['show', 'focus']);
});
