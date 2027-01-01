/**
 * Keeps the daemon process running: when it dies by itself it is started again on the same port, so the window
 * (and a tunnel) reconnects by itself. A daemon that keeps dying is left alone after a few tries. Every unexpected
 * exit is written down, because a native crash ends the daemon before it can log anything (issue #60).
 */
export interface DaemonProcess {
  on(event: 'message', fn: (m: unknown) => void): unknown;
  on(event: 'exit', fn: (code: number) => void): unknown;
  kill(): unknown;
}

/** Restarts allowed within the window; the next exit inside it is final. */
export const MAX_RESTARTS = 3;
export const RESTART_WINDOW_MS = 10 * 60_000;
export const RESTART_DELAY_MS = 500;
export const READY_TIMEOUT_MS = 15_000;

export interface SupervisorOptions<P extends DaemonProcess> {
  /** Start the process; `port` 0 = let it pick one. */
  fork(port: number): P;
  log(line: string): void;
  onUnexpectedExit?(code: number): void;
  /** It died too often (or could not be started again): the user has to restart the app. */
  gaveUp(code: number): void;
}

/** Windows reports a crash as an NTSTATUS, which is only recognisable in hex: 3221226356 is 0xC0000374. */
export function describeExitCode(code: number): string {
  const unsigned = code >>> 0;
  return unsigned >= 0x80000000 ? `${code}, 0x${unsigned.toString(16).toUpperCase()}` : String(code);
}

export class DaemonSupervisor<P extends DaemonProcess> {
  readonly #o: SupervisorOptions<P>;
  readonly #restarts: number[] = [];
  #process: P | null = null;
  #port = 0;
  #stopped = false;

  constructor(o: SupervisorOptions<P>) {
    this.#o = o;
  }

  /** The running process, or null while there is none. */
  get process(): P | null {
    return this.#process;
  }

  /** Start it and resolve with its port once it is ready. Rejects when this first start fails. */
  start(): Promise<number> {
    return new Promise((resolve, reject) => this.#launch(resolve, reject));
  }

  /** The app is on its way out: an exit from here on is expected, and nothing is started again. */
  stop(): void {
    this.#stopped = true;
  }

  #launch(onReady?: (port: number) => void, onFailed?: (e: Error) => void): void {
    const child = this.#o.fork(this.#port);
    this.#process = child;
    let ready = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      onFailed?.(new Error(`daemon did not start in ${READY_TIMEOUT_MS / 1000} s`));
      child.kill();
    }, READY_TIMEOUT_MS);
    child.on('message', (m) => {
      const { type, port } = (m ?? {}) as { type?: string; port?: number };
      if (type !== 'ready' || !port || timedOut) return;
      clearTimeout(timer);
      ready = true;
      this.#port = port;
      onReady?.(port);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (this.#process === child) this.#process = null;
      if (this.#stopped) return;
      this.#o.onUnexpectedExit?.(code);
      const what = `the daemon stopped unexpectedly (code ${describeExitCode(code)})`;
      // The very first start has someone waiting for it, who tells the user.
      if (onFailed && !ready) {
        this.#o.log(what);
        onFailed(new Error(`daemon exited with ${describeExitCode(code)}`));
        return;
      }
      const now = Date.now();
      while (this.#restarts.length && now - (this.#restarts[0] as number) >= RESTART_WINDOW_MS)
        this.#restarts.shift();
      if (this.#restarts.length >= MAX_RESTARTS) {
        this.#o.log(`${what}; not started again: ${MAX_RESTARTS} restarts in the last 10 minutes`);
        this.#o.gaveUp(code);
        return;
      }
      this.#restarts.push(now);
      this.#o.log(`${what}; starting it again (${this.#restarts.length} of ${MAX_RESTARTS})`);
      setTimeout(() => {
        if (!this.#stopped) this.#launch();
      }, RESTART_DELAY_MS);
    });
  }
}
