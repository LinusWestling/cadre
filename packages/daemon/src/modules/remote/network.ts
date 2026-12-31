import os from 'node:os';

const POLL_MS = 2000;
const SETTLE_MS = 500;
/** A timer this late means the computer slept. The wall clock runs on while the process does not. */
const SLEPT_MS = 15_000;

/** The addresses a connection can leave from. Link-local ones come and go without meaning anything. */
export function networkKey(interfaces = os.networkInterfaces()): string {
  return Object.entries(interfaces)
    .flatMap(([name, list]) =>
      (list ?? [])
        .filter((a) => !a.internal && !/^(?:169\.254\.|fe[89ab][0-9a-f]:)/i.test(a.address))
        .map((a) => `${name} ${a.address}`),
    )
    .sort()
    .join('\n');
}

/**
 * Calls `changed` once the computer has another address or woke up. A socket opened before that is dead, but the
 * operating system may take minutes to say so.
 */
export function watchNetwork(changed: () => void, read: () => string = networkKey): () => void {
  let key = read();
  let last = Date.now();
  let settle: NodeJS.Timeout | undefined;
  const poll = setInterval(() => {
    const now = Date.now();
    const slept = now - last > SLEPT_MS;
    last = now;
    const next = read();
    if (next === key && !slept) return;
    key = next;
    clearTimeout(settle);
    // Without any address there is nothing to dial from. The next change tells.
    if (key) settle = setTimeout(changed, SETTLE_MS).unref();
  }, POLL_MS).unref();
  return () => {
    clearInterval(poll);
    clearTimeout(settle);
  };
}
