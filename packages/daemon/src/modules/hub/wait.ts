export function raceTimeout<T>(
  p: Promise<T>,
  ms: number,
  signal: AbortSignal | undefined,
  onTimeout: () => T,
): Promise<T> {
  return new Promise<T>((resolve) => {
    const done = (v: T) => {
      clearTimeout(t);
      signal?.removeEventListener('abort', abort);
      resolve(v);
    };
    const abort = () => done(onTimeout());
    const t = setTimeout(abort, ms);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    else void p.then(done);
  });
}
