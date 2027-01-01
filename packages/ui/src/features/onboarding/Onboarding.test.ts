import { expect, it, vi } from 'vitest';
import { Onboarding } from './Onboarding.tsx';

const dom = vi.hoisted(() => ({
  focus: vi.fn(),
  querySelector: vi.fn(),
  refs: [] as { current: unknown }[],
}));
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useRef: () => dom.refs.shift(),
  useState: (initial: unknown) => [typeof initial === 'function' ? initial() : initial, vi.fn()],
  useEffect: () => {},
  useLayoutEffect: (run: () => void) => run(),
}));
vi.mock('../../state/app.tsx', () => ({ useApp: () => ({ conn: 'open', repo: null }) }));
vi.mock('../../domains/settings/data.ts', () => ({ useSettings: () => ({}) }));
vi.mock('../../domains/settings/CrashReports.tsx', () => ({
  useCrashReportChoice: () => undefined,
  CRASH_REPORT_TITLE: 'Send crash reports',
}));
vi.mock('../../design/hooks/useMedia.ts', () => ({ useMedia: () => false }));

it('restores focus to the visible setup step after connection recovery', () => {
  const flow = { current: { querySelector: dom.querySelector } };
  const wasBlocked = { current: false };
  dom.querySelector.mockReturnValue({ focus: dom.focus });
  const render = (disconnected: boolean) => {
    dom.refs = [{ current: null }, flow, { current: null }, { current: null }, { current: 0 }, wasBlocked];
    Onboarding({ onDone: vi.fn(), hidden: false, leaving: false, disconnected, finishing: false, error: '' });
  };

  render(true);
  expect(dom.focus).not.toHaveBeenCalled();
  render(false);
  expect(dom.querySelector).toHaveBeenCalledWith('.setup-layer:not([inert]) [data-setup-focus]');
  expect(dom.focus).toHaveBeenCalledWith({ preventScroll: true });
  render(false);
  expect(dom.focus).toHaveBeenCalledOnce();
});
