import { useSyncExternalStore } from 'react';
import { ApiError } from './client.ts';

/** `refused`: the computer said no. `unconfirmed`: no answer came, so the choice may have been kept. */
export type SwitchFailure = 'refused' | 'unconfirmed';

export interface SwitchState<T = boolean> {
  /** What the switch shows ahead of the saved value; undefined = the saved value. */
  want?: T;
  failed?: SwitchFailure;
  /** The choice that was not kept, to try again. */
  lost?: T;
}

/**
 * A switch that moves at once and saves behind it. Saves run one at a time and only the newest choice is sent
 * next, so quick flips cannot land out of order. A failed save shows the saved value again. `T` is what is saved
 * together: a switch, or a switch with its number.
 */
export function createSavedSwitch<T = boolean>() {
  let state: SwitchState<T> = {};
  let saving = false;
  const subs = new Set<() => void>();
  const set = (next: SwitchState<T>) => {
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
    async flip(on: T, save: (on: T) => Promise<unknown>): Promise<void> {
      set({ want: on });
      if (saving) return;
      saving = true;
      let sent: T | undefined;
      try {
        while (state.want !== undefined && state.want !== sent) {
          sent = state.want;
          await save(sent);
        }
        set({});
      } catch (e) {
        const lost = state.want ?? sent;
        set({
          failed: e instanceof ApiError ? 'refused' : 'unconfirmed',
          ...(lost === undefined ? {} : { lost }),
        });
      } finally {
        saving = false;
      }
    },
  };
}

// By setting, not by component: a switch that is closed and opened again joins the saves still under way.
type SavedSwitch<T> = ReturnType<typeof createSavedSwitch<T>>;
const switches = new Map<string, unknown>();
/** One setting has one type of value: the name decides it. */
export function savedSwitch<T = boolean>(setting: string): SavedSwitch<T> {
  let store = switches.get(setting) as SavedSwitch<T> | undefined;
  if (!store) {
    store = createSavedSwitch<T>();
    switches.set(setting, store);
  }
  return store;
}

/**
 * `setting` names what is saved. `save` rejects when the choice was not kept, and has put the saved value in its
 * store when it resolves.
 */
export function useSavedSwitch<T = boolean>(setting: string, saved: T, save: (on: T) => Promise<unknown>) {
  const store = savedSwitch<T>(setting);
  const { want, failed, lost } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return { on: want ?? saved, flip: (on: T) => void store.flip(on, save), failed, lost };
}
