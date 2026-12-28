import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { type Origin, reducedMotion } from '../../design/motion.ts';
import type { FailedSend } from '../../domains/sessions/logic.ts';

import type { UserItem } from '../../domains/sessions/timeline.ts';

const DURATION = 360;
const ARRIVAL_WINDOW = 1000;

export type OpeningSend = { origin: Origin | undefined; text: string; images: number; startedAt: number };

/** The draft, opening chat and confirmed item share a single clock. A late reply never replays the lift. */
export function animateOpening(bubble: HTMLElement, { origin, startedAt }: OpeningSend) {
  const duration = 340;
  const elapsed = Math.max(0, performance.now() - startedAt);
  if (!origin || elapsed >= duration || reducedMotion() || !bubble.animate) return;
  const rect = bubble.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const animation = bubble.animate(
    [
      {
        transform: `translate(${origin.left - rect.left}px,${origin.top - rect.top}px) scale(.92)`,
        transformOrigin: 'top left',
        opacity: 0.68,
      },
      { transform: 'none', transformOrigin: 'top left', opacity: 1 },
    ],
    { duration, delay: elapsed ? -elapsed : 0, easing: 'cubic-bezier(.33,1,.67,1)' },
  );
  return () => animation.cancel();
}

type Lift = { origin: Origin; clientSendId: string; expiresAt: number };

/**
 * Keep one visual bubble outside the clipped transcript while the real bubble owns layout and content.
 * Pending and confirmed rows can replace each other, even before the first frame.
 */
export function flySentBubble(
  scroller: HTMLElement,
  origin: Origin,
  findTarget: () => HTMLElement | null,
  onEnd: () => void,
) {
  const first = findTarget();
  if (!first || reducedMotion()) return null;

  const clone = first.cloneNode(true) as HTMLElement;
  clone.removeAttribute('data-testid');
  clone.removeAttribute('data-client-send-id');
  clone.removeAttribute('data-user-item-id');
  clone.classList.add('ag-send-flight');
  clone.setAttribute('aria-hidden', 'true');
  clone.inert = true;
  scroller.ownerDocument.body.append(clone);

  let target: HTMLElement | null = null;
  let frame: number | undefined;
  let x = origin.left;
  let y = origin.top;
  let progress = 0;
  const start = performance.now();

  const sync = () => {
    const next = findTarget();
    if (next !== target) {
      target?.removeAttribute('data-send-flying');
      target = next;
      target?.setAttribute('data-send-flying', '');
    }
    return target;
  };
  const cancel = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    target?.removeAttribute('data-send-flying');
    clone.remove();
  };
  const paint = (now: number) => {
    const bubble = sync();
    const rect = bubble?.getBoundingClientRect();
    const viewport = scroller.getBoundingClientRect();
    const elapsed = Math.max(0, now - start);
    if (
      !bubble ||
      !rect?.width ||
      !rect.height ||
      rect.bottom <= viewport.top ||
      rect.top >= viewport.bottom ||
      elapsed >= DURATION ||
      reducedMotion()
    ) {
      cancel();
      onEnd();
      return;
    }
    const eased = 1 - (1 - elapsed / DURATION) ** 3;
    // Keep the distance already traveled when a confirmation or scroll moves the landing point.
    const step = (eased - progress) / (1 - progress);
    x += (rect.left - x) * step;
    y += (rect.top - y) * step;
    progress = eased;
    const style = getComputedStyle(bubble);
    const scale = 0.88 + 0.12 * eased;
    clone.style.width = `${rect.width}px`;
    clone.style.border = style.border;
    clone.style.opacity = String(Number(style.opacity) * Math.min(1, 0.45 + eased));
    clone.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    clone.style.clipPath = `inset(${Math.max(0, viewport.top - y) / scale}px 0 0)`;
    frame = requestAnimationFrame(paint);
  };
  paint(start);
  return frame === undefined ? null : { sync, cancel };
}

export function useSendLift(
  scroller: RefObject<HTMLDivElement | null>,
  failed: FailedSend[],
  archived: boolean | undefined,
) {
  const request = useRef<Lift | undefined>(undefined);
  const flight = useRef<ReturnType<typeof flySentBubble>>(null);
  const visible = useRef(false);

  const stop = useCallback(() => {
    flight.current?.cancel();
    flight.current = null;
    request.current = undefined;
  }, []);

  useLayoutEffect(() => {
    visible.current = true;
    return () => {
      visible.current = false;
      stop();
    };
  }, [stop]);

  useLayoutEffect(() => {
    const lift = request.current;
    const scroll = scroller.current;
    if (!lift || !scroll) return;
    const { clientSendId } = lift;
    if (
      archived ||
      reducedMotion() ||
      (!flight.current && performance.now() >= lift.expiresAt) ||
      failed.some((send) => send.clientSendId === clientSendId)
    ) {
      stop();
      return;
    }

    if (flight.current) {
      flight.current.sync();
      return;
    }

    const selector = `[data-client-send-id="${CSS.escape(clientSendId)}"]`;
    flight.current = flySentBubble(
      scroll,
      lift.origin,
      () => scroll.querySelector<HTMLElement>(selector),
      stop,
    );
  });

  return (origin?: Origin) =>
    origin && !reducedMotion()
      ? (clientSendId: string) => {
          if (!visible.current) return;
          stop();
          request.current = { origin, clientSendId, expiresAt: performance.now() + ARRIVAL_WINDOW };
        }
      : undefined;
}

export function useOpeningSend(
  scroller: RefObject<HTMLDivElement | null>,
  firstUser: UserItem | undefined,
  loaded: boolean,
  hidden: boolean | undefined,
  initial: OpeningSend | undefined,
) {
  // Keep the new conversation at the top after confirmation so the bubble doesn't jump down
  // to the usual bottom-aligned position for short transcripts.
  const [startedHere] = useState(!!initial);
  const [pending, setPending] = useState(initial);
  useLayoutEffect(() => {
    if (!pending || (!firstUser && !loaded && !hidden)) return;
    if (firstUser?.text === pending.text && !hidden) {
      const row = scroller.current?.querySelector<HTMLElement>(
        `[data-user-item-id="${CSS.escape(firstUser.id)}"]`,
      );
      if (row) animateOpening(row, pending);
    }
    setPending(undefined);
  }, [pending, firstUser, loaded, scroller, hidden]);
  return { startedHere, opening: !firstUser && !loaded && !hidden ? pending : undefined };
}
