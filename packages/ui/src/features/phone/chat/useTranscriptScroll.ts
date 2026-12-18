import { type MouseEvent, useLayoutEffect, useRef, useState } from 'react';
import { followsTranscriptEnd } from '../logic.ts';

export function useTranscriptScroll(ready: boolean) {
  const streamRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const previousTop = useRef(0);
  const [following, setFollowing] = useState(true);

  function jumpToLatest() {
    pinned.current = true;
    setFollowing(true);
    const stream = streamRef.current;
    if (stream) {
      stream.scrollTop = stream.scrollHeight;
      previousTop.current = stream.scrollTop;
    }
  }

  function onScroll() {
    const stream = streamRef.current;
    if (!stream) return;
    pinned.current = followsTranscriptEnd(stream, previousTop.current, pinned.current);
    previousTop.current = stream.scrollTop;
    setFollowing(pinned.current);
  }

  function onExpand(event: MouseEvent<HTMLDivElement>) {
    if (
      event.target instanceof Element &&
      event.target.closest('details:not([open]) > summary, button[aria-expanded="false"]')
    ) {
      pinned.current = false;
    }
  }

  useLayoutEffect(() => {
    const stream = streamRef.current;
    const content = contentRef.current;
    if (!ready || !stream || !content) return;
    const follow = () => {
      if (pinned.current) {
        stream.scrollTop = stream.scrollHeight;
        previousTop.current = stream.scrollTop;
      } else {
        pinned.current = followsTranscriptEnd(stream);
        setFollowing(pinned.current);
      }
    };
    follow();
    // Text streaming and keyboard/composer resizing can change these heights without adding an item. The
    // border box, because the floating stack changes the transcript's padding, not its content.
    const observer = new ResizeObserver(follow);
    observer.observe(content, { box: 'border-box' });
    observer.observe(stream, { box: 'border-box' });
    return () => observer.disconnect();
  }, [ready]);

  return { streamRef, contentRef, onScroll, onExpand, jumpToLatest, following };
}
