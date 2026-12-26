import { useRef, useState, useSyncExternalStore } from 'react';

export interface SwitchState {
  /** What the switch shows ahead of the saved value; undefined = the saved value. */
  want?: boolean;
  failed: boolean;
}

/**
 * A switch that moves at once and saves behind it. Saves run one at a time and only the newest choice is sent
 * next, so quick flips cannot land out of order. A failed save shows the saved value again.
 */
export function createSavedSwitch(save: (on: boolean) => Promise<unknown>) {
  let state: SwitchState = { failed: false };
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
      };
    },
    async flip(on: boolean): Promise<void> {
      set({ want: on, failed: false });
      if (saving) return;
      saving = true;
      try {
        let sent: boolean | undefined;
        while (state.want !== undefined && state.want !== sent) {
          sent = state.want;
          await save(sent);
        }
        set({ failed: false });
      } catch {
        set({ failed: true });
      } finally {
        saving = false;
      }
    },
  };
}

/** `save` rejects when the choice was not kept, and has put the saved value in its store when it resolves. */
export function useSavedSwitch(saved: boolean, save: (on: boolean) => Promise<unknown>) {
  const latest = useRef(save);
  latest.current = save;
  const [store] = useState(() => createSavedSwitch((on) => latest.current(on)));
  const { want, failed } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return { on: want ?? saved, flip: (on: boolean) => void store.flip(on), failed };
}
