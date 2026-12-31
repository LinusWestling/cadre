import { useEffect, useRef, useState } from 'react';
import { useEscape } from './useEscape.ts';

/** Open/close state for a popover: closes on outside click and Escape (capture phase, see useEscape). */
export function usePopover<T extends HTMLElement = HTMLDivElement>() {
  const [open, setOpen] = useState(false);
  const ref = useRef<T>(null);
  useEscape(() => setOpen(false), open);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);
  return { open, setOpen, ref, toggle: () => setOpen((o) => !o) };
}
