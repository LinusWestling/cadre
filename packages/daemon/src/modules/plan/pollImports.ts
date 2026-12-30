/** One running read/commit and one pending timer per subscription. The owner persists its own checkpoint. */
export function pollImports<Batch>(options: {
  intervalMs: number;
  read: (signal: AbortSignal) => Promise<Batch>;
  commit: (batch: Batch, signal: AbortSignal) => Promise<unknown>;
  changed: () => void;
}) {
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: Promise<void> | undefined;
  let failures = 0;
  let intervalMs = options.intervalMs;
  let finishedAt = 0;
  function schedule() {
    clearTimeout(timer);
    const remaining = finishedAt + intervalMs * 2 ** failures - Date.now();
    timer = setTimeout(run, Math.max(0, remaining));
    timer.unref();
  }
  function run() {
    if (signal.aborted || active) return;
    clearTimeout(timer);
    active = Promise.resolve()
      .then(async () => {
        signal.throwIfAborted();
        const batch = await options.read(signal);
        signal.throwIfAborted();
        await options.commit(batch, signal);
        failures = 0;
      })
      .catch(() => {
        // Provider errors can contain credentials, private URLs or issue contents.
        failures = Math.min(3, failures + 1);
      })
      .finally(() => {
        active = undefined;
        if (signal.aborted) return;
        finishedAt = Date.now();
        schedule();
        options.changed();
      });
    options.changed();
  }
  return {
    run,
    // Rebase an idle timer on the last completed attempt. Active work uses the new delay at completion.
    setIntervalMs(next: number) {
      if (signal.aborted || next === intervalMs) return;
      intervalMs = next;
      if (timer && !active) schedule();
    },
    status: () => ({ busy: !!active, failed: failures > 0 }),
    async stop() {
      clearTimeout(timer);
      controller.abort();
      await active;
    },
  };
}
