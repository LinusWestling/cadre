import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export function useUsageInspector(
  taskView: { expanded: boolean; setExpanded: (open: boolean) => void },
  inline = false,
) {
  const panel = useRef<HTMLElement>(null);
  const overlayHost = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const host = panel.current;
    if (!inline || !host) return;
    // Measure the whole chat, including either inspector, as the sessions divider moves.
    const measure = () => setWide(host.clientWidth >= 820);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, [inline]);
  const { expanded, setExpanded } = taskView;
  useEffect(() => {
    if (expanded) setOpen(false);
  }, [expanded]);
  const onOpenChange = useCallback(
    (next: boolean) => {
      if (next && expanded) setExpanded(false);
      setOpen(next);
    },
    [expanded, setExpanded],
  );
  return { panel, overlayHost, open: open && !expanded, wide: inline && wide, onOpenChange };
}
