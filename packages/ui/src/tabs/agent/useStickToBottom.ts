import { type UIEvent, useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Keep a chat scrolled to the bottom while new items stream in, unless the user scrolled up. `scroller` goes
 * on the scrolling element, `content` on the element inside it that grows, `onScroll` on the scroller.
 * `pin()` sticks to the bottom again (after the user sends). Re-pins when `resetKey` changes and scrolls
 * whenever one of `deps` changes. `startPinned: false` leaves the first position to the caller, and `unpin()`
 * lets go of the bottom (something further up is shown on request).
 */
export function useStickToBottom(resetKey: string, deps: unknown[], startPinned = true) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const stick = useRef(startPinned);
  const lastTop = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run on every transcript change
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [...deps, resetKey]);
  const key = useRef(resetKey);
  useEffect(() => {
    if (key.current === resetKey) return;
    key.current = resetKey;
    stick.current = true;
  }, [resetKey]);
  // Content also grows without a new item (live output, card actions): keep the bottom pinned.
  useEffect(() => {
    const el = scroller.current;
    const inner = content.current;
    if (!el || !inner || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(inner);
    return () => ro.disconnect();
  }, []);
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    // Only a move up unpins: content growing under a programmatic scroll must not.
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    if (atBottom) stick.current = true;
    else if (el.scrollTop < lastTop.current) stick.current = false;
    lastTop.current = el.scrollTop;
  };
  const pin = () => {
    stick.current = true;
  };
  const unpin = () => {
    stick.current = false;
  };
  return { scroller, content, onScroll, pin, unpin };
}
