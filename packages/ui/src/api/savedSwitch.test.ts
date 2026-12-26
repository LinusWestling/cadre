import { describe, expect, it } from 'vitest';
import { createSavedSwitch } from './savedSwitch.ts';

function rig() {
  const saves: Array<{ on: boolean; done: () => void; fail: () => void }> = [];
  const store = createSavedSwitch(
    (on) =>
      new Promise<void>((done, reject) => saves.push({ on, done, fail: () => reject(new Error('no')) })),
  );
  return { saves, store };
}
const settle = () => new Promise((r) => setTimeout(r));

describe('saved switch', () => {
  it('moves before the save is done and follows the saved value after', async () => {
    const { saves, store } = rig();
    void store.flip(true);
    expect(store.getSnapshot()).toEqual({ want: true, failed: false });
    saves[0]!.done();
    await settle();
    expect(store.getSnapshot()).toEqual({ failed: false });
  });

  it('goes back and says so when the save fails', async () => {
    const { saves, store } = rig();
    void store.flip(true);
    saves[0]!.fail();
    await settle();
    expect(store.getSnapshot()).toEqual({ failed: true });
  });

  it('saves quick flips one at a time and ends on the last', async () => {
    const { saves, store } = rig();
    void store.flip(true);
    void store.flip(false);
    expect(saves.map((s) => s.on)).toEqual([true]);
    saves[0]!.done();
    await settle();
    expect(saves.map((s) => s.on)).toEqual([true, false]);
    expect(store.getSnapshot().want).toBe(false);
    saves[1]!.done();
    await settle();
    expect(store.getSnapshot()).toEqual({ failed: false });
  });
});
