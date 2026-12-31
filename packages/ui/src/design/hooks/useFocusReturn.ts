import { useEffect, useRef } from 'react';

/**
 * When an overlay (usage details, terminal drawer) closes and nothing else took the keyboard, give focus
 * back to what had it before. `inside` matches the overlay's own elements, which never count.
 */
export function useFocusReturn(open: boolean, inside: string): void {
  const last = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const on = (e: FocusEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && t !== document.body && !t.closest(inside)) last.current = t;
    };
    document.addEventListener('focusin', on);
    return () => document.removeEventListener('focusin', on);
  }, [inside]);
  const was = useRef(open);
  useEffect(() => {
    if (was.current && !open) {
      const p = last.current;
      const t = setTimeout(() => {
        const a = document.activeElement;
        if (p?.isConnected && (!a || a === document.body)) p.focus();
      }, 30);
      was.current = open;
      return () => clearTimeout(t);
    }
    was.current = open;
  }, [open]);
}
