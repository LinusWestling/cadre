import { useLayoutEffect, useRef, useState } from 'react';

export function useUsageInspector(inline = false) {
  const panel = useRef<HTMLElement>(null);
  const overlayHost = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const host = panel.current;
    if (!inline || !host) return;
    // Measure the whole chat, including the inspector, as the sessions divider moves.
    const measure = () => setWide(host.clientWidth >= 820);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, [inline]);
  return { panel, overlayHost, open, wide: inline && wide, onOpenChange: setOpen };
}
