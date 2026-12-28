import { type PointerEvent, useRef, useState } from 'react';

/**
 * Size of a panel the user resizes by dragging a grip. Spread `handleProps` on the grip. While
 * dragging, `size` follows the pointer through `clamp`; `onCommit` gets the final size once, when
 * the pointer is released, cancelled or loses capture (persist it there). `direction: 'up'` grows
 * as the pointer moves up (a bottom drawer). `measure` reads the size to start from when the current
 * one is not known (e.g. a CSS default): it gets the grip element.
 */
export function useDragResize({
  initial,
  clamp,
  onCommit,
  direction = 'right',
  measure,
}: {
  initial: number | (() => number);
  clamp: (px: number) => number;
  onCommit: (px: number) => void;
  direction?: 'right' | 'up';
  measure?: (grip: HTMLElement) => number;
}) {
  const [size, setSize] = useState(initial);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ id: number; origin: number; start: number; last: number } | null>(null);
  const coordinate = (e: PointerEvent) => (direction === 'up' ? -e.clientY : e.clientX);
  const finish = (e: PointerEvent) => {
    if (drag.current?.id !== e.pointerId) return;
    const { last } = drag.current;
    drag.current = null;
    setDragging(false);
    onCommit(last);
  };
  const handleProps = {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (drag.current || e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      const start = measure ? measure(e.currentTarget) : size;
      drag.current = { id: e.pointerId, origin: coordinate(e), start, last: start };
      setSize(start);
      setDragging(true);
    },
    onPointerMove(e: PointerEvent) {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      d.last = clamp(d.start + coordinate(e) - d.origin);
      setSize(d.last);
    },
    onPointerUp: finish,
    onPointerCancel: finish,
    onLostPointerCapture: finish,
  };
  return { size, setSize, dragging, handleProps };
}
