/**
 * One recovery dispatch at a time across the hub's recovery coordinators (restart and usage-limit).
 * Each checks its slots just before it dispatches, so two of them must never do that in the same gap:
 * both would see the same free per-parent or tree slot and start a child each.
 */
export class RecoveryGate {
  #busy = false;
  readonly #released: (() => void)[] = [];

  get busy(): boolean {
    return this.#busy;
  }

  /** Called after every dispatch ends, so a coordinator that was held back looks again. */
  onRelease(fn: () => void): void {
    this.#released.push(fn);
  }

  async run(fn: () => Promise<void>): Promise<void> {
    this.#busy = true;
    try {
      await fn();
    } finally {
      this.#busy = false;
      for (const released of this.#released) released();
    }
  }
}
