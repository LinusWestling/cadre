import { showsWork } from './gate.ts';
import type { HeadlessScreen } from './screen.ts';

/** After Esc / a withdrawn approval: how long to wait for hooks, and how long to watch the screen. */
const INTERRUPT_SETTLE_MS = 400;
const INTERRUPT_WATCH_MS = 3000;
/** The same for a message that interrupts: it waits for the turn to be over, so look longer. */
const PROMPT_WATCH_MS = 10_000;
/** Stop clicks within this window (and no hook in between) send no further Esc. */
const ESC_REPEAT_MS = 5000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface InterruptHost {
  screen: HeadlessScreen;
  /** A turn is running or waiting. */
  busy(): boolean;
  closed(): boolean;
  /** The screen says the turn was interrupted: end it. */
  interrupted(): Promise<void>;
}

/**
 * Esc, Ctrl-C or No in Claude's own dialog interrupt the turn without a Stop hook. When no hook
 * follows and the screen shows Claude's "Interrupted" line over an empty input box, the turn is
 * over. Also turns repeated Stop clicks into one Esc.
 */
export class InterruptWatch {
  readonly #host: InterruptHost;
  /** Bumped on every hook, so the watch can tell whether Claude reported anything since. */
  #hookSeq = 0;
  #watching = false;
  /** The last Esc that Stop sent. */
  #lastEsc: { at: number; hookSeq: number } | null = null;

  constructor(host: InterruptHost) {
    this.#host = host;
  }

  /** Still looking whether an earlier Esc ended the turn. */
  get watching(): boolean {
    return this.#watching;
  }

  /** Claude reported something. */
  hook(): void {
    this.#hookSeq += 1;
  }

  /**
   * One Esc per Stop, not per click: the app shows "running" until Claude's screen says
   * "Interrupted", and a second Esc at Claude's then-idle prompt opens its rewind panel.
   * Another Esc goes out only once Claude did something since (a hook) or a while passed.
   * True: send it (recorded as sent).
   */
  takeEsc(): boolean {
    const now = Date.now();
    if (this.#lastEsc && this.#lastEsc.hookSeq === this.#hookSeq && now - this.#lastEsc.at < ESC_REPEAT_MS)
      return false;
    this.#lastEsc = { at: now, hookSeq: this.#hookSeq };
    return true;
  }

  async watch(sameTurn?: () => boolean): Promise<void> {
    const host = this.#host;
    if (this.#watching || !host.busy()) return;
    this.#watching = true;
    try {
      const seq = this.#hookSeq;
      const until = Date.now() + (sameTurn ? PROMPT_WATCH_MS : INTERRUPT_WATCH_MS);
      let stopped = 0;
      await sleep(INTERRUPT_SETTLE_MS);
      while (Date.now() < until && !host.closed()) {
        const stillCurrent = () => host.busy() && (sameTurn ? sameTurn() : this.#hookSeq === seq);
        if (!stillCurrent()) return;
        const st = await host.screen.state();
        if (!stillCurrent()) return;
        const rows = host.screen.rows();
        const tail = rows
          .map((r) => r.text)
          .filter((t) => t.trim())
          .slice(-12)
          .join('\n');
        // Claude redraws in steps: for a message, believe it when two looks in a row show no more work.
        const over = /\bInterrupted\b/.test(tail) && !(sameTurn && showsWork(rows));
        stopped = st.input.found && !st.dialog && over ? stopped + 1 : 0;
        if (stopped >= (sameTurn ? 2 : 1)) {
          await host.interrupted();
          return;
        }
        await sleep(200);
      }
    } finally {
      this.#watching = false;
    }
  }
}
