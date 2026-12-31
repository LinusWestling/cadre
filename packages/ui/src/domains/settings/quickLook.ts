import {
  type Appearance,
  type AppearancePatch,
  mergeAppearance,
  type Skin,
  skins,
} from '../../state/appearance.ts';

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

/**
 * Looks applied on click, one after the other. A click can arrive while the previous one is still saving, so
 * each change and its undo are worked out from what is really saved when its turn comes. A failed save leaves
 * the last undo in place. Both actions resolve to whether there is something to undo.
 */
export function lookEditor(commit: (patch: LookPatch) => Promise<void>) {
  let saved: Appearance;
  let undo: LookPatch | null = null;
  let waiting = 0;
  let queue: Promise<unknown> = Promise.resolve();
  function enqueue(step: () => Promise<void>): Promise<boolean> {
    waiting++;
    const run = queue
      .then(step)
      .then(() => undo !== null)
      .finally(() => {
        waiting--;
      });
    queue = run.catch(() => {});
    return run;
  }
  async function apply(patch: LookPatch) {
    const change = lookChange(saved, patch);
    if (!change) return null;
    await commit(change.next);
    saved = mergeAppearance(saved, change.next);
    return change.undo;
  }
  return {
    /** The app's appearance, which can also change elsewhere. Ignored while changes are on their way. */
    sync(value: Appearance) {
      if (!waiting) saved = value;
    },
    edit: (patch: LookPatch | ((value: Appearance) => LookPatch)) =>
      enqueue(async () => {
        undo = (await apply(typeof patch === 'function' ? patch(saved) : patch)) ?? undo;
      }),
    undo: () =>
      enqueue(async () => {
        if (undo) await apply(undo);
        undo = null;
      }),
  };
}
