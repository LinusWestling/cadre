import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceEntrance } from './WorkspaceEntrance.tsx';

const hooks = vi.hoisted(() => ({
  refs: [] as { current: unknown }[],
  cleanup: undefined as (() => void) | undefined,
}));
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useRef: () => hooks.refs.shift(),
  useLayoutEffect: (run: () => (() => void) | undefined) => {
    hooks.cleanup = run();
  },
}));
vi.mock('../../design/hooks/useMedia.ts', () => ({ useMedia: () => false }));

afterEach(() => {
  hooks.cleanup?.();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mount({ ready = true, composer = true } = {}) {
  const events = new EventTarget();
  const focus = vi.fn();
  const setSelectionRange = vi.fn();
  const value = 'What can I do here?';
  const done = vi.fn();
  const bounds = { width: 900, height: 600, x: 0, y: 0 };
  const rect = { getBoundingClientRect: () => bounds };
  const overlay = { ...rect, hidden: false, style: { removeProperty: vi.fn() } };
  const curtain = { hidden: false, style: {} };
  const context = { setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn() };
  const canvas = { getContext: () => context };
  const host = {
    querySelector(selector: string) {
      if (selector === '.setup-departure') return null;
      if (selector.includes('textarea'))
        return composer ? { focus, value, setSelectionRange, getClientRects: () => [bounds] } : null;
      if (selector.startsWith('[data-entrance-ready]') && !ready) return null;
      if (selector.includes('[data-testid="composer"]') && !composer) return null;
      return rect;
    },
  };
  let frame: FrameRequestCallback | undefined;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frame = cb;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('window', events);
  vi.stubGlobal(
    'KeyboardEvent',
    class extends Event {
      readonly key: string;
      constructor(type: string, init: KeyboardEventInit) {
        super(type, init);
        this.key = init.key ?? '';
      }
    },
  );
  vi.stubGlobal('document', { documentElement: {} });
  vi.stubGlobal('getComputedStyle', () => ({ color: 'white' }));
  vi.stubGlobal(
    'MutationObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(performance, 'now').mockReturnValue(0);
  hooks.refs = [overlay, curtain, canvas].map((current) => ({ current }));
  WorkspaceEntrance({ workspace: { current: host as unknown as HTMLDivElement }, onDone: done });
  return {
    done,
    context,
    focus,
    events,
    setSelectionRange,
    value,
    frame: (elapsed: number) => frame?.(elapsed),
  };
}

it.each([{ ready: false }, { composer: false }])(
  'lands when the workspace never becomes ready (%j)',
  (state) => {
    const run = mount(state);
    run.frame(880);
    run.frame(3379);
    expect(run.done).not.toHaveBeenCalled();
    run.frame(3380);
    run.frame(4350);
    expect(run.done).toHaveBeenCalledOnce();
    expect(run.focus).toHaveBeenCalledTimes(state.composer === false ? 0 : 1);
  },
);

it('finishes in the first frame back after the overall deadline', () => {
  const run = mount({ ready: false });
  run.frame(100);
  run.frame(6000);
  expect(run.done).toHaveBeenCalledOnce();
});

it('plays once and lets the keystroke that skips the entrance keep its default action', () => {
  const normal = mount();
  normal.frame(880);
  expect(normal.context.clearRect).toHaveBeenCalled();
  expect(normal.done).not.toHaveBeenCalled();
  normal.frame(1850);
  normal.frame(2000);
  expect(normal.done).toHaveBeenCalledOnce();
  hooks.cleanup?.();

  const skipped = mount();
  skipped.frame(900);
  expect(skipped.events.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', cancelable: true }))).toBe(
    true,
  );
  skipped.frame(1850);
  expect(skipped.focus).toHaveBeenCalledOnce();
  expect(skipped.setSelectionRange).toHaveBeenCalledWith(skipped.value.length, skipped.value.length);
  expect(skipped.done).toHaveBeenCalledOnce();
});

it.each(['Enter', 'Backspace', 'Delete'])('keeps %s from sending or deleting the first draft', (key) => {
  const run = mount();
  const skip = new KeyboardEvent('keydown', { key, cancelable: true });
  expect(run.events.dispatchEvent(skip)).toBe(false);
  expect(run.done).toHaveBeenCalledOnce();
  expect(run.setSelectionRange).toHaveBeenCalledWith(run.value.length, run.value.length);
});
