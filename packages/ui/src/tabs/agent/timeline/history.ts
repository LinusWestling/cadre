import { startTransition, useEffect, useLayoutEffect, useRef, useState } from 'react';

// Pending sends, permissions and other actions are separate from this list and always render.
export function initialOffset(count: number, target: string | undefined) {
  return target ? 0 : Math.max(0, count - 12);
}

/** Paint the latest exchanges first. A switch can interrupt the expensive Markdown render of older turns. */
export function useHistory(count: number, target: string | undefined) {
  const timeline = useRef<HTMLDivElement>(null);
  const [complete, setComplete] = useState(false);
  const offset = complete ? 0 : initialOffset(count, target);
  const anchor = useRef<{ row: HTMLElement; top: number } | null>(null);
  const hasContent = count > 0;
  const deferred = offset > 0;
  useEffect(() => {
    if (!hasContent || complete) return;
    if (!deferred) {
      setComplete(true);
      return;
    }
    const frame = requestAnimationFrame(() => {
      startTransition(() => setComplete(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [hasContent, deferred, complete]);

  useLayoutEffect(() => {
    const list = timeline.current;
    const scroll = list?.closest('.ag-scroll');
    const previous = anchor.current;
    anchor.current = null;
    if (!list || !scroll) return;
    if (!offset) {
      // The browser may have already anchored the scroll. Correct only the remaining displacement.
      if (previous && list.contains(previous.row) && !target)
        scroll.scrollTop = previous.row.offsetTop - previous.top;
      return;
    }
    const row = list.firstElementChild;
    if (!(row instanceof HTMLElement)) return;
    const remember = () => {
      anchor.current = { row, top: row.offsetTop - scroll.scrollTop };
    };
    remember();
    scroll.addEventListener('scroll', remember);
    return () => scroll.removeEventListener('scroll', remember);
  });
  return { timeline, offset };
}
