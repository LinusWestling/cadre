import { afterEach, describe, expect, it, vi } from 'vitest';
import { animateOpening, flySentBubble } from './sendLift.ts';

const origin = { left: 140, top: 420, width: 560, height: 40 };

function harness() {
  let nextFrame: FrameRequestCallback | undefined;
  let reduced = false;
  const append = vi.fn();
  const clone = {
    classList: { add: vi.fn() },
    style: { transform: '' },
    setAttribute: vi.fn(),
    removeAttribute: vi.fn(),
    remove: vi.fn(),
  };
  vi.spyOn(performance, 'now').mockReturnValue(0);
  vi.stubGlobal('window', { matchMedia: () => ({ matches: reduced }) });
  vi.stubGlobal('getComputedStyle', () => ({ opacity: '1', border: 'none' }));
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    nextFrame = callback;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {
    nextFrame = undefined;
  });

  const scroller = {
    getBoundingClientRect: () => ({ top: 80, bottom: 400 }),
    ownerDocument: { body: { append } },
  } as unknown as HTMLElement;
  function bubble(left: number, top: number) {
    const attributes = new Set<string>();
    const node = {
      getBoundingClientRect: () => ({ left, top, bottom: top + 44, width: 200, height: 44 }),
      cloneNode: () => clone,
      setAttribute: (name: string) => attributes.add(name),
      removeAttribute: (name: string) => attributes.delete(name),
    } as unknown as HTMLElement;
    return { node, isFlying: () => attributes.has('data-send-flying') };
  }
  const position = () => clone.style.transform;
  return {
    append,
    clone,
    scroller,
    bubble,
    position,
    paint: (now: number) => nextFrame?.(now),
    reduce: () => {
      reduced = true;
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('desktop composer lift', () => {
  it('starts at the composer even when the first target is already the confirmed item', () => {
    const h = harness();
    const confirmed = h.bubble(490, 250);
    const end = vi.fn();
    flySentBubble(h.scroller, origin, () => confirmed.node, end);
    expect(h.position()).toBe('translate(140px, 420px) scale(0.88)');
    expect(confirmed.isFlying()).toBe(true);
    h.paint(360);
    expect(confirmed.isFlying()).toBe(false);
    expect(h.clone.remove).toHaveBeenCalledOnce();
    expect(end).toHaveBeenCalledOnce();
  });

  it('keeps the same visual bubble and elapsed time when confirmation replaces its row', () => {
    const h = harness();
    const pending = h.bubble(490, 350);
    const confirmed = h.bubble(490, 220);
    let target = pending.node;
    const end = vi.fn();
    const flight = flySentBubble(h.scroller, origin, () => target, end);

    h.paint(100);
    const before = h.position();
    target = confirmed.node;
    flight?.sync();
    expect(pending.isFlying()).toBe(false);
    expect(confirmed.isFlying()).toBe(true);
    expect(h.position()).toBe(before);
    h.paint(200);
    expect(h.position()).not.toBe(before);
    expect(h.append).toHaveBeenCalledOnce();
    h.paint(360);
    expect(end).toHaveBeenCalledOnce();
    expect(confirmed.isFlying()).toBe(false);
  });

  it('releases the real row on view cleanup and stops when the send disappears', () => {
    const h = harness();
    const pending = h.bubble(490, 350);
    const end = vi.fn();
    const flight = flySentBubble(h.scroller, origin, () => pending.node, end);
    flight?.cancel();
    expect(pending.isFlying()).toBe(false);
    h.paint(360);
    expect(end).not.toHaveBeenCalled();

    let target: HTMLElement | null = pending.node;
    flySentBubble(h.scroller, origin, () => target, end);
    target = null;
    h.paint(100);
    expect(pending.isFlying()).toBe(false);
    expect(end).toHaveBeenCalledOnce();
  });

  it('skips the animation for reduced motion and releases an active row if the preference changes', () => {
    const h = harness();
    const confirmed = h.bubble(490, 250);
    const end = vi.fn();
    flySentBubble(h.scroller, origin, () => confirmed.node, end);
    h.reduce();
    h.paint(100);
    expect(confirmed.isFlying()).toBe(false);
    expect(end).toHaveBeenCalledOnce();
    expect(flySentBubble(h.scroller, origin, () => confirmed.node, end)).toBeNull();
    expect(h.append).toHaveBeenCalledOnce();
  });
});

it('continues the first send from the original clock and never replays after a slow start', () => {
  const h = harness();
  const animate = vi.fn(() => ({ cancel: vi.fn() }));
  const bubble = Object.assign(h.bubble(450, 90).node, { animate });
  const opening = { origin, startedAt: 0, text: 'hello', images: 0 };
  animateOpening(bubble, opening);
  expect(animate).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ duration: 340, delay: 0 }),
  );
  vi.mocked(performance.now).mockReturnValue(120);
  animateOpening(bubble, opening);
  expect(animate).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ delay: -120 }));
  vi.mocked(performance.now).mockReturnValue(450);
  animateOpening(bubble, opening);
  h.reduce();
  vi.mocked(performance.now).mockReturnValue(0);
  animateOpening(bubble, opening);
  expect(animate).toHaveBeenCalledTimes(2);
});
