import type { ConnectPlan } from '@aieditor/shared';
import { type ConnectRelay, relayStatus } from './connectRelay.ts';

/** A subscription can start on another device. */
const RECHECK_MS = 5 * 60_000;
/**
 * The subscription of a Cadre account arrives here by itself (`entitle`). This is only for a relay that stops asking for
 * one, and for a phone that gets a place on another computer.
 */
const ACCOUNT_RECHECK_MS = 60 * 60_000;

interface Host {
  relay: ConnectRelay;
  /** The current account, or null. */
  session(): string | null;
  /** So long until the phones are tried again, if the relay sells its own subscription and a phone waits for it. */
  waiting(): number | undefined;
  redial(): void;
  lost(session: string): void;
  changed(): void;
}

/** What the relay wants before it connects phones again, and when it is asked once more. */
export class ConnectNeeds {
  readonly #host: Host;
  #needed = false;
  #account = false;
  #timer?: NodeJS.Timeout;
  #asking = false;

  constructor(host: Host) {
    this.#host = host;
  }

  get status(): { needsPlan: boolean; needs?: 'account' } {
    return { needsPlan: this.#needed, ...(this.#needed && this.#account ? { needs: 'account' } : {}) };
  }

  /** A phone was refused (402). With a good proof that is about this phone alone: it is none of the devices. */
  async refused(): Promise<void> {
    this.#again();
    if (this.#needed || this.#asking) return;
    this.#asking = true;
    const session = this.#host.session();
    const plan = session
      ? await this.#host.relay.plan(session).catch((error) => {
          if (relayStatus(error) === 401) this.#host.lost(session);
          return undefined;
        })
      : undefined;
    this.#asking = false;
    // A phone that got through meanwhile, or another account, has settled it.
    if (!session || this.#host.session() !== session) return;
    if (plan) this.#account = plan.needs === 'account';
    if (plan?.access === 'active') {
      this.#account = true;
      this.#again();
      return;
    }
    this.#needed = true;
    this.#again();
    this.#host.changed();
  }

  #again(): void {
    clearTimeout(this.#timer);
    const wait = this.#account ? ACCOUNT_RECHECK_MS : (this.#host.waiting() ?? RECHECK_MS);
    this.#timer = setTimeout(() => this.#host.redial(), wait).unref();
  }

  /** Something got through, or a proof was taken. True: until now it did not. */
  settled(): boolean {
    if (!this.#needed) return false;
    clearTimeout(this.#timer);
    this.#needed = false;
    this.#host.changed();
    return true;
  }

  /** What the relay says when somebody looks. */
  said(plan: ConnectPlan): void {
    if (plan.access === 'free' || plan.access === 'active') {
      if (this.settled()) this.#host.redial();
    } else if (this.#needed && this.#account !== (plan.needs === 'account')) {
      this.#account = plan.needs === 'account';
      this.#host.changed();
    }
  }

  /** Another account, or none. */
  reset(): void {
    clearTimeout(this.#timer);
    this.#needed = false;
    this.#account = false;
  }
}
