import { type Appearance, type AppearancePatch, type Skin, skins } from '../../state/appearance.ts';

type Look = Pick<Appearance, 'theme' | 'skin' | 'hue' | 'off'>;
export type LookPatch = Partial<Look>;

/** Only what a click really changes. Null when the choice was already active. */
export function lookChange(value: Appearance, patch: AppearancePatch) {
  const next: LookPatch = {};
  const undo: LookPatch = {};
  const take = <K extends keyof Look>(key: K) => {
    const wanted = patch[key];
    if (wanted === undefined || wanted === value[key]) return;
    next[key] = wanted;
    undo[key] = value[key];
  };
  take('theme');
  take('skin');
  take('hue');
  take('off');
  return Object.keys(next).length ? { next, undo } : null;
}

/** Another skin and another accent. Light or dark stays: that choice is about the room, not taste. */
export function surpriseLook(value: Appearance, hues: number[], random = Math.random): LookPatch {
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)] as T;
  return {
    skin: pick<Skin>(skins.filter((skin) => skin !== value.skin)),
    hue: pick(hues.filter((hue) => value.off || hue !== value.hue)),
    off: false,
  };
}
