import { type UIEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

// A user may scroll before the browser delivers the first programmatic scroll event.
export function scrollToEnd(
  el: Pick<HTMLElement, 'scrollTop' | 'scrollHeight'>,
  lastTop: { current: number },
) {
  el.scrollTop = el.scrollHeight;
  lastTop.current = el.scrollTop;
}

/**
 * Keep a chat scrolled to the bottom while new items stream in, unless the user scrolled up. `scroller` goes
 * on the scrolling element, `content` on the element inside it that grows, `onScroll` on the scroller.
 * `pin()` sticks to the bottom again (after the user sends). Re-pins when `resetKey` changes and scrolls
 * whenever one of `deps` changes.
 */
export function useStickToBottom(resetKey: string, deps: unknown[]) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [following, follow] = useState(true);
  const stick = useRef(true);
  const lastTop = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run on every transcript change
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) scrollToEnd(el, lastTop);
  }, [...deps, resetKey]);
  const key = useRef(resetKey);
  useEffect(() => {
    if (key.current === resetKey) return;
    key.current = resetKey;
    follow(true);
    stick.current = true;
  }, [resetKey]);
  // Content also grows without a new item (live output, card actions), and the chat gets shorter when
  // something under it opens (the agents, a longer message): keep the bottom pinned.
  useEffect(() => {
    const el = scroller.current;
    const inner = content.current;
    if (!el || !inner || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (stick.current) scrollToEnd(el, lastTop);
    });
    ro.observe(inner);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    // Only a move up unpins: content growing under a programmatic scroll must not.
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    if (atBottom) stick.current = true;
    else if (el.scrollTop < lastTop.current) stick.current = false;
    follow(stick.current);
    lastTop.current = el.scrollTop;
  };
  const pin = useCallback(() => {
    stick.current = true;
    follow(true);
    const el = scroller.current;
    if (el) scrollToEnd(el, lastTop);
  }, []);
  const reveal = (row: Element) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - 32;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    lastTop.current = el.scrollTop;
    follow(stick.current);
    if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
      row.animate?.([{ backgroundColor: 'var(--sel)' }, { backgroundColor: 'transparent' }], {
        duration: 900,
      });
  };
  return { scroller, content, onScroll, pin, following, reveal };
}
