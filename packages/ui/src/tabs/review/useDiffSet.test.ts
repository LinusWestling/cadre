import { expect, it, vi } from 'vitest';
import { useDiffSet } from './useDiffSet.ts';

const effects = vi.hoisted(() => vi.fn());
vi.mock('../../state/app.tsx', () => ({ useApp: () => ({ repo: { id: 'r' }, conn: 'open' }) }));
vi.mock('react', () => ({
  useMemo: (read: () => unknown) => read(),
  useState: (read: () => unknown) => [read(), vi.fn()],
  useRef: () => ({ current: null }),
  useEffect: effects,
}));

it('keeps the active patch queue and its selection in sync across repeated commit clicks', () => {
  const dependencies = (to: string, path: string) => {
    effects.mockClear();
    useDiffSet(
      [
        { side: 'base', path: 'x' },
        { side: 'base', path: 'y' },
      ],
      { side: 'base', path },
      { from: 'a', to },
      'history',
      0,
    );
    return effects.mock.calls.map(([, deps]) => deps as unknown[]);
  };
  const first = dependencies('b', 'x');
  const restarts = (to: string, path: string) =>
    dependencies(to, path).map((deps, i) => deps.some((value, j) => !Object.is(value, first[i]?.[j])));
  expect(restarts('b', 'x')).toEqual([false, false]);
  expect(restarts('b', 'y')).toEqual([false, true]);
  expect(restarts('c', 'x')).toEqual([true, true]);
});
