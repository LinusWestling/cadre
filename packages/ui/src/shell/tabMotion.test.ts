import { useLayoutEffect, useRef } from 'react';
import { expect, it, vi } from 'vitest';
import { TABS, useTabMotion, visitedTabs } from './tabMotion.ts';

it('keeps a split preview mounted after closing the split', () => {
  const visited = visitedTabs(new Set(['agent']), 'agent', true);
  expect(visited.has('preview')).toBe(true);
  expect(visitedTabs(visited, 'agent', false)).toBe(visited);
});

vi.mock('react', () => ({ useLayoutEffect: vi.fn(), useRef: vi.fn() }));
vi.mock('../design/motion.ts', () => ({ reducedMotion: () => false, settle: 'linear' }));

it('moves only the indicator on tab switches, skipping startup, settings and reselects', () => {
  const panel = vi.fn((_frames: Keyframe[]) => ({ cancel: vi.fn() }));
  const indicator = vi.fn(() => ({ cancel: vi.fn() }));
  const buttons = TABS.map((_, i) => ({ offsetLeft: 80 * i, offsetWidth: 80, animate: indicator }));
  const el = { animate: panel, parentElement: { querySelectorAll: () => buttons } };
  const refs: { current: unknown }[] = [];
  let pos = 0;
  vi.mocked(useRef).mockImplementation((initial: unknown) => (refs[pos++] ??= { current: initial }));
  const effects: (() => unknown)[] = [];
  vi.mocked(useLayoutEffect).mockImplementation((fn) => {
    effects.push(fn);
  });
  const render = (tab: (typeof TABS)[number] | null) => {
    pos = 0;
    useTabMotion(tab).current = el as unknown as HTMLDivElement;
    for (const effect of effects.splice(0)) effect();
  };
  render('agent');
  render('review');
  expect(indicator).toHaveBeenCalledTimes(1);
  expect(panel).not.toHaveBeenCalled();
  render('review');
  expect(indicator).toHaveBeenCalledTimes(1);
  expect(panel).not.toHaveBeenCalled();
  render('agent');
  render(null);
  render('preview');
  expect(indicator).toHaveBeenCalledTimes(2);
  expect(panel).not.toHaveBeenCalled();
});
