import { expect, it } from 'vitest';
import { defaults, mergeAppearance, skins } from '../../state/appearance.ts';
import { lookChange, surpriseLook } from './quickLook.ts';

const value = { ...defaults, theme: 'dark' as const, skin: 'opaque' as const, hue: 354 };

it('undoes only what the click changed, so a newer change elsewhere survives', () => {
  const change = lookChange(value, { hue: 216, off: false });
  expect(change).toEqual({ next: { hue: 216 }, undo: { hue: 354 } });
  const later = mergeAppearance(value, { ...change?.next, theme: 'light' });
  expect(mergeAppearance(later, change?.undo ?? {})).toEqual({ ...value, theme: 'light' });
});

it('restores "No accent" after picking a colour', () => {
  expect(lookChange({ ...value, off: true }, { hue: 354, off: false })?.undo).toEqual({ off: true });
});

it('ignores a choice that is already active', () => {
  expect(lookChange(value, { skin: 'opaque' })).toBeNull();
});

it('always surprises with another skin and accent and keeps the theme', () => {
  for (const roll of [0, 0.5, 0.999]) {
    const look = surpriseLook(value, [354, 23, 216], () => roll);
    expect(skins).toContain(look.skin);
    expect(look.skin).not.toBe(value.skin);
    expect([23, 216]).toContain(look.hue);
    expect(look).not.toHaveProperty('theme');
  }
});
