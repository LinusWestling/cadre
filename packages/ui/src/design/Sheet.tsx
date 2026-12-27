import { type ReactNode, useId, useRef } from 'react';
import { IconButton } from './controls.tsx';
import { useEscape } from './hooks/useEscape.ts';
import { reducedMotion } from './motion.ts';

export function sheetGesture(dx: number, dy: number): 'tap' | 'dismiss' | 'drag' {
  const sideways = Math.abs(dx);
  if (dy >= 48 && dy > sideways) return 'dismiss';
  return Math.max(sideways, Math.abs(dy)) < 12 ? 'tap' : 'drag';
}

export function pullDistance(dy: number, height: number) {
  const limit = Math.max(1, height * 0.6);
  return dy <= 0 ? 0 : limit * (1 - Math.exp(-dy / limit));
}

/** Bottom sheet with a pinned header and a scrollable body. */
export function Sheet({
  title,
  children,
  onClose,
  gap = 'var(--s3)',
  tall,
  testId,
}: {
  title: ReactNode;
  children: ReactNode;
  onClose: () => void;
  gap?: string;
  tall?: boolean;
  testId?: string;
}) {
  useEscape(onClose);
  const titleId = useId();
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const dragged = useRef(false);
  const surface = useRef<HTMLDivElement>(null);
  function reset() {
    const el = surface.current;
    start.current = null;
    if (!el) return;
    el.style.removeProperty('transition');
    el.style.removeProperty('translate');
    el.parentElement?.style.removeProperty('--pull');
  }

  return (
    <div
      className="veil sheet-backdrop"
      onClick={(e) => e.target === e.currentTarget && onClose()}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <div ref={surface} className={tall ? 'sheet tall' : 'sheet'} data-testid={testId}>
        <button
          type="button"
          className="bare sheet-grab"
          aria-label="Dismiss sheet"
          onClick={(e) => {
            if (e.detail === 0 || !dragged.current) onClose();
          }}
          onPointerDown={(e) => {
            if (!e.isPrimary || e.button !== 0) return;
            dragged.current = false;
            start.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const from = start.current,
              el = surface.current;
            if (!el || from?.id !== e.pointerId || reducedMotion()) return;
            const h = el.offsetHeight;
            const y = pullDistance(e.clientY - from.y, h);
            el.style.transition = 'none';
            el.style.translate = `0 ${y}px`;
            el.parentElement?.style.setProperty('--pull', `${Math.round((y / Math.max(1, h)) * 100)}%`);
          }}
          onPointerCancel={reset}
          onLostPointerCapture={reset}
          onPointerUp={(e) => {
            const from = start.current;
            if (from?.id !== e.pointerId) return;
            const gesture = sheetGesture(e.clientX - from.x, e.clientY - from.y);
            dragged.current = gesture !== 'tap';
            reset();
            if (gesture === 'dismiss') onClose();
          }}
        />
        <div className="sheet-header">
          <div className="sheet-title" id={titleId}>
            {title}
          </div>
          <IconButton icon="x" label="Close" ghost data-autofocus onClick={onClose} />
        </div>
        <div className="sheet-body" style={{ gap }}>
          {children}
        </div>
      </div>
    </div>
  );
}
