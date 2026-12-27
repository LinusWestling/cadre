import { useRef } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { reducedMotion } from '../../design/motion.ts';

export const backGesture = (dx: number, dy: number, width: number) =>
  dx > Math.max(64, width * 0.26) && dx > Math.abs(dy) * 1.25;

/** Scrub on the back control. The system owns the screen edge and browser history. */
export function BackButton({ onBack }: { onBack: () => void }) {
  const drag = useRef<{ x: number; y: number; page: HTMLElement; id: number } | null>(null);
  const moved = useRef(false);
  function cancel() {
    const page = drag.current?.page;
    drag.current = null;
    if (!page || !moved.current) return;
    page.classList.add('returning');
    page.classList.remove('tracking');
    page.style.removeProperty('--back-offset');
  }
  return (
    <button
      type="button"
      className="pround quiet ph-back"
      onPointerDown={(e) => {
        const page = e.currentTarget.closest<HTMLElement>('.ppage.over');
        if (!e.isPrimary || e.button !== 0 || !page) return;
        moved.current = false;
        if (e.clientX < 20) return;
        drag.current = { page, id: e.pointerId, x: e.clientX, y: e.clientY };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || e.pointerId !== d.id) return;
        const dx = e.clientX - d.x;
        if (!moved.current && Math.max(Math.abs(dx), Math.abs(e.clientY - d.y)) < 10) return;
        moved.current = true;
        if (reducedMotion()) return;
        d.page.classList.remove('returning');
        d.page.classList.add('tracking');
        d.page.style.setProperty('--back-offset', `${Math.max(0, dx)}px`);
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (!d || e.pointerId !== d.id) return;
        if (!moved.current || !backGesture(e.clientX - d.x, e.clientY - d.y, d.page.offsetWidth)) {
          cancel();
          return;
        }
        drag.current = null;
        onBack();
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onClick={(e) => {
        if (!e.detail || !moved.current) onBack();
      }}
      aria-label="Back"
    >
      <Icon name="cl" size="l" />
    </button>
  );
}
