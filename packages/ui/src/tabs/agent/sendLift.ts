import { type RefObject, useCallback, useLayoutEffect, useRef } from 'react';
import { type Origin, reducedMotion } from '../../design/motion.ts';
import type { FailedSend } from '../../domains/sessions/logic.ts';
import type { UserItem } from '../../domains/sessions/timeline.ts';

const DURATION = 360;
const ARRIVAL_WINDOW = 1000;

export type OpeningSend = { origin: Origin; text: string; expiresAt: number };
type Lift = { origin: Origin; clientSendId: string; expiresAt: number } | OpeningSend;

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
  firstUser: UserItem | undefined,
  failed: FailedSend[],
  archived: boolean | undefined,
  takeOpening: (() => OpeningSend | undefined) | undefined,
) {
  const request = useRef<Lift | undefined>(undefined);
  const flight = useRef<ReturnType<typeof flySentBubble>>(null);
  const attempt = useRef<(() => void) | null>(null);
  const visible = useRef(false);
  const take = useRef(takeOpening);
  take.current = takeOpening;

  const stop = useCallback(() => {
    flight.current?.cancel();
    flight.current = null;
    request.current = undefined;
  }, []);

  useLayoutEffect(() => {
    visible.current = true;
    // Defer the one-time transfer until the newly created chat is mounted and visible.
    const frame = requestAnimationFrame(() => {
      const opening = take.current?.();
      if (!opening || request.current || reducedMotion()) return;
      request.current = opening;
      attempt.current?.();
    });
    return () => {
      visible.current = false;
      cancelAnimationFrame(frame);
      stop();
    };
  }, [stop]);

  useLayoutEffect(() => {
    attempt.current = () => {
      const lift = request.current;
      const scroll = scroller.current;
      if (!lift || !scroll) return;
      const clientSendId = 'clientSendId' in lift ? lift.clientSendId : undefined;
      if (
        archived ||
        reducedMotion() ||
        (!flight.current && performance.now() >= lift.expiresAt) ||
        (clientSendId && failed.some((send) => send.clientSendId === clientSendId))
      ) {
        stop();
        return;
      }

      if (flight.current) {
        flight.current.sync();
        return;
      }

      const selector = clientSendId
        ? `[data-client-send-id="${CSS.escape(clientSendId)}"]`
        : 'text' in lift && firstUser?.text === lift.text
          ? `[data-user-item-id="${CSS.escape(firstUser.id)}"]`
          : null;
      if (!selector) return;
      flight.current = flySentBubble(
        scroll,
        lift.origin,
        () => scroll.querySelector<HTMLElement>(selector),
        stop,
      );
    };
    attempt.current();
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

export function openingSend(text: string, origin: Origin): OpeningSend {
  return { text, origin, expiresAt: performance.now() + ARRIVAL_WINDOW };
}
