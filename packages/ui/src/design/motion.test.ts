import { expect, it, vi } from 'vitest';
import { markPointerOpen, reducedMotion, revealFrames } from './motion.ts';

const card = { left: 25, top: 10, width: 100, height: 40 };
it('starts at the clicked card and reveals the actual destination without stretching text', () => {
  expect(revealFrames(card, { left: 10, top: 20, width: 400, height: 240 })).toEqual([
    { transform: 'translate(-135px,-110px)', clipPath: 'inset(100px 150px round 16px)', opacity: 0.55 },
    { transform: 'translate(0,0)', clipPath: 'inset(0px 0px round 0px)', opacity: 1 },
  ]);
});
it('skips hidden tabs and clamps the clip when a destination is smaller', () => {
  expect(revealFrames(card, { ...card, width: 0 })).toEqual([]);
  expect(revealFrames(card, { ...card, width: 10 })[0]?.clipPath).toBe('inset(0px 0px round 16px)');
});

it('suppresses Web Animations in reduced motion and off the browser', () => {
  expect(reducedMotion()).toBe(true);
  vi.stubGlobal('window', {
    matchMedia: (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }),
  });
  try {
    expect(reducedMotion()).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('unfolds inline menus from their trigger only for pointer opens and cancels on unmount', () => {
  const cancel = vi.fn();
  const animate = vi.fn(() => ({ cancel }));
  const pointer = vi.fn(() => false);
  vi.stubGlobal('document', { documentElement: { hasAttribute: pointer } });
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  const menu = {
    previousElementSibling: { matches: () => true, getBoundingClientRect: () => card },
    getBoundingClientRect: () => ({ ...card, width: 360 }),
    animate,
  } as unknown as HTMLElement;
  try {
    markPointerOpen(menu);
    expect(animate).not.toHaveBeenCalled();
    pointer.mockReturnValue(true);
    const cleanup = markPointerOpen(menu);
    expect(animate).toHaveBeenCalledWith(
      revealFrames(card, { ...card, width: 360 }),
      expect.objectContaining({ duration: 245 }),
    );
    cleanup?.();
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
