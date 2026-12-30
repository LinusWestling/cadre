import { useLayoutEffect, useRef } from 'react';
import { expect, it, vi } from 'vitest';
import { TABS, tabDirection, useTabMotion, visitedTabs } from './tabMotion.ts';

it('keeps a split preview mounted after closing the split', () => {
  const visited = visitedTabs(new Set(['agent']), 'agent', true);
  expect(visited.has('preview')).toBe(true);
  expect(visitedTabs(visited, 'agent', false)).toBe(visited);
});
it('enters each workspace from the side of its tab in all six directions', () => {
  for (const [i, from] of TABS.entries()) {
    for (const [j, to] of TABS.entries()) expect(tabDirection(from, to)).toBe(i === j ? 0 : i < j ? 1 : -1);
  }
});

it('skips startup, settings, and reselecting the current workspace', () => {
  for (const tab of TABS) {
    expect(tabDirection(null, tab)).toBe(0);
    expect(tabDirection(tab, null)).toBe(0);
    expect(tabDirection(tab, tab)).toBe(0);
  }
});

vi.mock('react', () => ({ useLayoutEffect: vi.fn(), useRef: vi.fn() }));
vi.mock('../design/motion.ts', () => ({ reducedMotion: () => false, settle: 'linear' }));

it('moves the indicator once on selection and waits for checkout before revealing the panel', () => {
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
  const render = (tab: 'agent' | 'review', pending: boolean) => {
    pos = 0;
    useTabMotion(tab, pending).current = el as unknown as HTMLDivElement;
    for (const effect of effects.splice(0)) effect();
  };
  render('agent', false);
  render('review', true);
  expect(indicator).toHaveBeenCalledTimes(1);
  expect(panel).not.toHaveBeenCalled();
  render('review', false);
  expect(indicator).toHaveBeenCalledTimes(1);
  expect(panel).toHaveBeenCalledTimes(1);
  // Fading the workspace briefly exposes the unblurred wallpaper through every panel.
  expect(panel.mock.calls[0]?.[0]).toEqual([{ transform: 'translateX(16px)' }, { transform: 'none' }]);
});
