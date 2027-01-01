import { expect, it } from 'vitest';
import { type Appearance, defaults, mergeAppearance, skins } from '../../state/appearance.ts';
import { type LookPatch, lookChange, lookEditor, surpriseLook } from './quickLook.ts';

const value = { ...defaults, theme: 'dark' as const, skin: 'opaque' as const, hue: 354, off: false };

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

/** Saves that finish only when told to, as a slow disk would. */
function slowEditor() {
  let look: Appearance = value;
  const saves: { patch: LookPatch; done: (error?: Error) => void }[] = [];
  const editor = lookEditor(
    (patch) =>
      new Promise((resolve, reject) => {
        saves.push({
          patch,
          done: (error) => {
            if (error) return reject(error);
            look = mergeAppearance(look, patch);
            resolve();
          },
        });
      }),
  );
  editor.sync(look);
  const settle = async (error?: Error) => {
    await expect.poll(() => saves.length).toBeGreaterThan(0);
    saves.shift()?.done(error);
  };
  return { editor, settle, saves, look: () => look };
}

it('keeps the latest choice when it returns to the look before a pending save', async () => {
  const { editor, settle, look } = slowEditor();
  const clicks = [editor.edit({ skin: 'neon' }), editor.edit({ skin: 'opaque' })];
  // A render in between still carries the look from before the save.
  editor.sync(value);
  await settle();
  await settle();
  await Promise.all(clicks);
  expect(look().skin).toBe('opaque');
});

it('undoes to the look the last click replaced, also when that one was still saving', async () => {
  const { editor, settle, look } = slowEditor();
  const clicks = [editor.edit({ skin: 'neon' }), editor.edit({ skin: 'clay' })];
  await settle();
  await settle();
  expect(await Promise.all(clicks)).toEqual([true, true]);
  const undone = [editor.undo(), editor.undo()];
  await settle();
  expect(await Promise.all(undone)).toEqual([false, false]);
  expect(look().skin).toBe('neon');
});

it('carries on from the saved look after a failed save', async () => {
  const { editor, settle, saves, look } = slowEditor();
  const failed = expect(editor.edit({ skin: 'neon' })).rejects.toThrow('disk');
  const next = editor.edit({ skin: 'clay' });
  await settle(new Error('disk'));
  await failed;
  await settle();
  await next;
  const undone = editor.undo();
  await settle();
  await undone;
  expect(look()).toEqual(value);
  expect(saves).toEqual([]);
});
