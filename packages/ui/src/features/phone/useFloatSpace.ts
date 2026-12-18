import { useCallback, useEffect, useRef } from 'react';

/**
 * The floating bottom stack of a page covers what scrolls under it, so the scroll padding has to follow its
 * real height: the composer grows with the draft and the agents board opens and closes. Writes
 * `--ph-float-h` on the page the stack sits in, and takes it away again when the stack goes.
 *
 * A callback ref, so a stack that mounts later (the composer returns after a request was answered) is
 * measured from its first frame.
 */
export function useFloatSpace(): (stack: HTMLElement | null) => void {
  const stop = useRef<() => void>(() => {});
  useEffect(() => () => stop.current(), []);
  return useCallback((stack: HTMLElement | null) => {
    stop.current();
    stop.current = () => {};
    const page = stack?.parentElement;
    if (!stack || !page) return;
    const write = (height: number) => page.style.setProperty('--ph-float-h', `${height}px`);
    const observer = new ResizeObserver(([entry]) => {
      const box = entry?.borderBoxSize[0];
      write(box ? box.blockSize : stack.offsetHeight);
    });
    observer.observe(stack, { box: 'border-box' });
    write(stack.offsetHeight);
    stop.current = () => {
      observer.disconnect();
      page.style.removeProperty('--ph-float-h');
    };
  }, []);
}
