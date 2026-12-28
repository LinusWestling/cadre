import type { PointerEvent } from 'react';
import { expect, it, vi } from 'vitest';
import { useDragResize } from './useDragResize.ts';

const update = vi.hoisted(() => vi.fn());
vi.mock('react', () => ({
  useRef: (current: unknown) => ({ current }),
  useState: (value: unknown) => [value, update],
}));

it('adopts the measured preset immediately, before the first movement, and ends capture once', () => {
  const commit = vi.fn();
  const { handleProps: grip } = useDragResize({
    initial: 0,
    measure: () => 375 / 2,
    clamp: (n) => n,
    onCommit: commit,
  });
  const event = {
    pointerId: 1,
    button: 0,
    clientX: 480,
    preventDefault: vi.fn(),
    currentTarget: { setPointerCapture: vi.fn() },
  } as unknown as PointerEvent<HTMLElement>;
  grip.onPointerDown(event);
  expect(update.mock.calls).toEqual([[375 / 2], [true]]);
  grip.onLostPointerCapture(event);
  grip.onPointerUp(event);
  expect(commit).toHaveBeenCalledExactlyOnceWith(375 / 2);
  grip.onPointerDown(event);
  grip.onPointerMove({ ...event, clientX: 500 });
  grip.onPointerCancel(event);
  expect(commit).toHaveBeenLastCalledWith(375 / 2 + 20);
});
