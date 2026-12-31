import { describe, expect, it } from 'vitest';
import { ApiError } from './client.ts';
import { createSavedSwitch, savedSwitch } from './savedSwitch.ts';

function rig(store = createSavedSwitch()) {
  const saves: Array<{ on: boolean; done: () => void; fail: (e?: Error) => void }> = [];
  const save = (on: boolean) =>
    new Promise<void>((done, reject) =>
      saves.push({
        on,
        done,
        fail: (e = new ApiError({ code: 'bad_request', message: 'no' })) => reject(e),
      }),
    );
  return { saves, store, flip: (on: boolean) => void store.flip(on, save) };
}
const settle = () => new Promise((r) => setTimeout(r));

describe('saved switch', () => {
  it('moves before the save is done and follows the saved value after', async () => {
    const { saves, store, flip } = rig();
    flip(true);
    expect(store.getSnapshot()).toEqual({ want: true });
    saves[0]!.done();
    await settle();
    expect(store.getSnapshot()).toEqual({});
  });

  it('goes back, says so and keeps the lost choice when the save fails', async () => {
    const { saves, store, flip } = rig();
    flip(true);
    saves[0]!.fail();
    await settle();
    expect(store.getSnapshot()).toEqual({ failed: 'refused', lost: true });
  });

  it('tries the newest choice again as a whole, a false in it included', async () => {
    const store = createSavedSwitch<{ on: boolean; pct: number }>();
    const sent: unknown[] = [];
    let fail: (e: Error) => void = () => {};
    const save = (v: unknown) => {
      sent.push(v);
      return new Promise<void>((_, reject) => {
        fail = reject;
      });
    };
    void store.flip({ on: true, pct: 80 }, save);
    void store.flip({ on: false, pct: 70 }, save);
    fail(new Error('disconnected'));
    await settle();
    const { lost } = store.getSnapshot();
    expect(lost).toEqual({ on: false, pct: 70 });
    void store.flip(lost!, save);
    expect(sent.at(-1)).toEqual({ on: false, pct: 70 });
  });

  it('saves quick flips one at a time and ends on the last', async () => {
    const { saves, store, flip } = rig();
    flip(true);
    flip(false);
    expect(saves.map((s) => s.on)).toEqual([true]);
    saves[0]!.done();
    await settle();
    expect(saves.map((s) => s.on)).toEqual([true, false]);
    expect(store.getSnapshot().want).toBe(false);
    saves[1]!.done();
    await settle();
    expect(store.getSnapshot()).toEqual({});
  });

  it('does not claim a lost answer was a refusal', async () => {
    const { saves, store, flip } = rig();
    flip(true);
    saves[0]!.fail(new Error('disconnected'));
    await settle();
    expect(store.getSnapshot()).toEqual({ failed: 'unconfirmed', lost: true });
  });

  it('a switch closed and opened again joins the saves under way, so the last choice wins', async () => {
    const { saves, store, flip } = rig(savedSwitch('test'));
    const close = store.subscribe(() => {});
    flip(false);
    flip(true);
    close();
    const again = savedSwitch('test');
    expect(again.getSnapshot().want).toBe(true);
    flip(false);
    saves[0]!.done();
    await settle();
    expect(saves.map((s) => s.on)).toEqual([false]);
    expect(again.getSnapshot()).toEqual({});
  });

  it('says a failure once', async () => {
    const { saves, store, flip } = rig();
    const close = store.subscribe(() => {});
    flip(true);
    saves[0]!.fail();
    await settle();
    close();
    expect(store.getSnapshot()).toEqual({});
  });
});

it('keeps a failed device grant local while another device is saving', async () => {
  const first = rig(savedSwitch('device-notifications:first'));
  const second = rig(savedSwitch('device-notifications:second'));
  first.flip(true);
  second.flip(false);
  first.saves[0]!.fail();
  await settle();
  expect(first.store.getSnapshot()).toEqual({ failed: 'refused', lost: true });
  expect(second.store.getSnapshot()).toEqual({ want: false });
  second.saves[0]!.done();
  await settle();
  expect(second.store.getSnapshot()).toEqual({});
});
