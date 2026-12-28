import { useLayoutEffect, useState } from 'react';
import { useDragResize } from './hooks/useDragResize.ts';
import './splitPane.css';

/** Clamp only the displayed size. Grow back to the user's choice when space returns. */
export function paneBounds(available: number, min: number, reserve: number, preferred: number) {
  const max = Math.max(0, available - reserve);
  const low = Math.min(min, max);
  return { min: low, max, size: Math.max(low, Math.min(preferred, max)) };
}

export function useSplitPane(initial: number, min: number, reserve: number, axis: 'right' | 'up' = 'right') {
  const [el, host] = useState<HTMLDivElement | null>(null);
  const [available, setAvailable] = useState(initial + reserve);
  useLayoutEffect(() => {
    if (!el) return;
    const measure = () => {
      const px = axis === 'right' ? el.clientWidth : el.clientHeight;
      if (px) setAvailable(px);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [axis, el]);
  const clamp = (n: number) => paneBounds(available, min, reserve, n).size;
  const drag = useDragResize({
    initial,
    clamp,
    direction: axis,
    measure: (grip) =>
      (axis === 'right' ? grip.previousElementSibling?.clientWidth : grip.nextElementSibling?.clientHeight) ??
      initial,
    onCommit: () => {},
  });
  const bounds = paneBounds(available, min, reserve, drag.size);
  return { host, axis, available, ...drag, ...bounds, reset: () => drag.setSize(initial) };
}

export function PaneGrip({ pane, label }: { pane: ReturnType<typeof useSplitPane>; label: string }) {
  const vertical = pane.axis === 'right';
  return (
    // biome-ignore lint/a11y/useSemanticElements: this is an interactive window splitter
    <div
      role="separator"
      aria-label={label}
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      tabIndex={0}
      aria-valuemin={pane.min}
      aria-valuemax={pane.max}
      aria-valuenow={Math.round(pane.size)}
      title={`${label} · Double-click to reset`}
      className="pane-grip"
      {...pane.handleProps}
      onDoubleClick={pane.reset}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 48 : 12;
        const value =
          e.key === 'Home'
            ? pane.min
            : e.key === 'End'
              ? pane.max
              : e.key === (vertical ? 'ArrowRight' : 'ArrowUp')
                ? pane.size + step
                : e.key === (vertical ? 'ArrowLeft' : 'ArrowDown')
                  ? pane.size - step
                  : null;
        if (value === null) return;
        e.preventDefault();
        pane.setSize(Math.min(pane.max, Math.max(pane.min, value)));
      }}
    />
  );
}
