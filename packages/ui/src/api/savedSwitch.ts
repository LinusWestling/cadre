import { useSyncExternalStore } from 'react';
import { ApiError, PausedError } from './client.ts';

/** `refused`: the computer said no. `unconfirmed`: no answer came, so the choice may have been kept. */
export type SwitchFailure = 'refused' | 'unconfirmed';

export interface SwitchState {
  /** What the switch shows ahead of the saved value; undefined = the saved value. */
  want?: boolean;
  failed?: SwitchFailure;
}

/**
 * A switch that moves at once and saves behind it. Saves run one at a time and only the newest choice is sent
 * next, so quick flips cannot land out of order. A failed save shows the saved value again.
 */
export function createSavedSwitch() {
  let state: SwitchState = {};
  let saving = false;
  const subs = new Set<() => void>();
  const set = (next: SwitchState) => {
    state = next;
    for (const f of subs) f();
  };
  return {
    getSnapshot: () => state,
    subscribe(f: () => void) {
      subs.add(f);
      return () => {
        subs.delete(f);
        // Said once: opening the settings again starts clean.
        if (!subs.size && !saving) state = {};
      };
    },
    async flip(on: boolean, save: (on: boolean) => Promise<unknown>): Promise<void> {
      set({ want: on });
      if (saving) return;
      saving = true;
      try {
        let sent: boolean | undefined;
        while (state.want !== undefined && state.want !== sent) {
          sent = state.want;
          await save(sent);
        }
        set({});
      } catch (e) {
        // A phone that was put away reads the saved value again when it is back.
        if (e instanceof PausedError) set({});
        else set({ failed: e instanceof ApiError ? 'refused' : 'unconfirmed' });
      } finally {
        saving = false;
      }
    },
  };
}

// By setting, not by component: a switch that is closed and opened again joins the saves still under way.
const switches = new Map<string, ReturnType<typeof createSavedSwitch>>();
export function savedSwitch(setting: string) {
  let store = switches.get(setting);
  if (!store) {
    store = createSavedSwitch();
    switches.set(setting, store);
  }
  return store;
}

/**
 * `setting` names what is saved. `save` rejects when the choice was not kept, and has put the saved value in its
 * store when it resolves.
 */
export function useSavedSwitch(setting: string, saved: boolean, save: (on: boolean) => Promise<unknown>) {
  const store = savedSwitch(setting);
  const { want, failed } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return { on: want ?? saved, flip: (on: boolean) => void store.flip(on, save), failed };
}
