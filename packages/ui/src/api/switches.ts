import { useCallback, useEffect, useRef, useState } from 'react';
import { toastError } from './action.ts';
import { useApiContext } from './context.ts';

/**
 * Switches that change at once. A tap while the last one is still being saved is settled by one more save, on
 * top of what that one returned. When a save fails the switch goes back.
 */
export function createSwitches<T extends { enabled: boolean }>(
  keyOf: (item: T) => string,
  write: (item: T, enabled: boolean) => Promise<T>,
  changed: (wanted: ReadonlyMap<string, boolean>) => void,
) {
  const wanted = new Map<string, boolean>();
  const saving = new Map<string, Promise<void>>();
  const publish = () => changed(new Map(wanted));
  async function settle(item: T) {
    const key = keyOf(item);
    let saved = item;
    try {
      for (let want = wanted.get(key); want !== undefined && want !== saved.enabled; want = wanted.get(key))
        saved = await write(saved, want);
    } finally {
      saving.delete(key);
      wanted.delete(key);
      publish();
    }
  }
  return {
    flip(item: T, enabled: boolean): Promise<void> {
      const key = keyOf(item);
      wanted.set(key, enabled);
      publish();
      const running = saving.get(key);
      if (running) return running;
      const run = settle(item);
      // A switch that is already back where it was has nothing to save and is settled by now.
      if (wanted.has(key)) saving.set(key, run);
      return run;
    },
  };
}

/** `on(item)` is what to show; `flip` saves it and toasts a failure. */
export function useSwitches<T extends { enabled: boolean }>(
  keyOf: (item: T) => string,
  write: (item: T, enabled: boolean) => Promise<T>,
) {
  const { toast } = useApiContext();
  const [wanted, setWanted] = useState<ReadonlyMap<string, boolean>>(new Map());
  const latest = useRef({ keyOf, write, toast });
  useEffect(() => {
    latest.current = { keyOf, write, toast };
  });
  const [switches] = useState(() =>
    createSwitches<T>(
      (item) => latest.current.keyOf(item),
      (item, enabled) => latest.current.write(item, enabled),
      setWanted,
    ),
  );
  const flip = useCallback(
    (item: T, enabled: boolean) =>
      void switches.flip(item, enabled).catch((e) => toastError(e, latest.current.toast)),
    [switches],
  );
  return { on: (item: T) => wanted.get(keyOf(item)) ?? item.enabled, flip };
}
