import { expect, it } from 'vitest';
import { TABS, tabDirection } from './tabMotion.ts';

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
