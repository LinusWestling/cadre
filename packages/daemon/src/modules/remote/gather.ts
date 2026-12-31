export interface GatherTiming {
  /** Nothing new for this long: send. 0 sends at once (tests). */
  quietMs: number;
  /** Steady news cannot hold the first of it back longer than this. */
  maxMs: number;
}

/** Every push costs a request at the relay and a glance from the user: what comes close together goes out once. */
export const GATHER: GatherTiming = { quietMs: 20_000, maxMs: 60_000 };

/** Runs once after the news stops. Idle, it holds no timer. */
export class Gather {
  readonly #run: () => void;
  readonly #timing: GatherTiming;
  #timer: NodeJS.Timeout | undefined;
  #first = 0;

  constructor(run: () => void, timing: GatherTiming = GATHER) {
    this.#run = run;
    this.#timing = timing;
  }

  /** Something new came. */
  add(): void {
    if (!this.#timing.quietMs) {
      this.#run();
      return;
    }
    const now = performance.now();
    if (this.#timer) clearTimeout(this.#timer);
    else this.#first = now;
    const wait = Math.min(this.#timing.quietMs, Math.max(0, this.#first + this.#timing.maxMs - now));
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#run();
    }, wait);
    this.#timer.unref();
  }

  cancel(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
