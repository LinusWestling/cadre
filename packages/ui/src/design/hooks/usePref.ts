import { useCallback, useSyncExternalStore } from 'react';

/** A value kept in localStorage. Reads and writes never throw: without storage it lives in memory. */
type Pref = string | number | boolean;
const unsaved = new Map<string, string>();
const subscribers = new Map<string, Set<() => void>>();

export function subscribePref(key: string, listener: () => void): () => void {
  const subs = subscribers.get(key) ?? new Set();
  subscribers.set(key, subs);
  subs.add(listener);
  const external = (e: StorageEvent) => {
    if (e.key === key || e.key === null) listener();
  };
  globalThis.addEventListener?.('storage', external);
  return () => {
    subs.delete(listener);
    if (!subs.size) subscribers.delete(key);
    globalThis.removeEventListener?.('storage', external);
  };
}

export function readPref<T extends Pref>(key: string, fallback: T, parse: (raw: string) => T): T;
export function readPref(key: string, fallback: string): string;
export function readPref(key: string, fallback: Pref, parse: (raw: string) => Pref = String): Pref {
  try {
    const raw = unsaved.get(key) ?? localStorage.getItem(key);
    return raw === null ? fallback : parse(raw);
  } catch {
    return fallback;
  }
}

export function writePref(key: string, value: Pref): void {
  try {
    localStorage.setItem(key, String(value));
    unsaved.delete(key);
  } catch {
    unsaved.set(key, String(value));
  }
  for (const listener of subscribers.get(key) ?? []) listener();
}

/** State backed by `readPref`/`writePref`; subscribed by key. */
export function usePref<T extends Pref>(
  key: string,
  fallback: T,
  parse: (raw: string) => T,
): readonly [T, (v: T) => void];
export function usePref(key: string, fallback: string): readonly [string, (v: string) => void];
export function usePref(
  key: string,
  fallback: Pref,
  parse: (raw: string) => Pref = String,
): readonly [Pref, (v: never) => void] {
  const subscribe = useCallback((cb: () => void) => subscribePref(key, cb), [key]);
  const value = useSyncExternalStore(subscribe, () => readPref(key, fallback, parse));
  return [value, (next: Pref) => writePref(key, next)] as const;
}
