import type { AccountStatus, DesktopBridge } from '@aieditor/shared';
import { ApiError } from '../../api/client.ts';
import { createLiveValue, type LiveApi, type LiveStore } from '../../api/live.ts';
import { desktop } from '../../state/desktop.ts';
import type { AccountHere } from './logic.ts';

/** `undefined`: not read yet. `null`: this daemon has no account. */
export const accountStatus = createLiveValue({
  method: 'account.status',
  params: {},
  reloadOn: 'account.changed',
});

type Bridge = Pick<DesktopBridge, 'openInBrowser' | 'comeForward'>;
const isHttps = (url: string) => URL.canParse(url) && new URL(url).protocol === 'https:';

/**
 * What somebody presses about the account, once per connection, so it goes on when its screen closes. The daemon decides
 * what a press leads to, and its status is what counts. Here is only what the status can't say: that a press is under
 * way or failed, that the browser did not open, and that a sign-in which began here has arrived.
 */
export class AccountFlow {
  readonly status: LiveStore<AccountStatus | null | undefined>;
  readonly #api: LiveApi;
  readonly #bridge: Bridge | undefined;
  #here: AccountHere = { arrived: 0 };
  /** Only the newest press may say what came of it. */
  #press = 0;
  /** A sign-in from this window is on its way. */
  #coming = false;
  #watching = false;
  readonly #readers = new Set<() => void>();

  constructor(api: LiveApi, bridge: Bridge | undefined = desktop) {
    this.#api = api;
    this.#bridge = bridge;
    this.status = accountStatus(api);
  }

  subscribe = (reader: () => void): (() => void) => {
    this.#readers.add(reader);
    return () => void this.#readers.delete(reader);
  };
  here = (): AccountHere => this.#here;

  #set(change: Partial<AccountHere>): void {
    this.#here = { ...this.#here, ...change };
    for (const reader of this.#readers) reader();
  }

  /** The same press twice is one. Any other one takes the place of the one before. */
  #begin(busy: NonNullable<AccountHere['busy']>): (() => boolean) | undefined {
    if (this.#here.busy === busy) return undefined;
    const press = ++this.#press;
    this.#set({ busy });
    return () => press === this.#press;
  }

  /** What the daemon says now. A lost connection keeps what was known, and the next one asks again. */
  #read = (): Promise<unknown> => this.status.reload().catch(() => {});

  async signIn(): Promise<void> {
    const mine = this.#begin('signIn');
    if (!mine) return;
    this.#coming = false;
    this.#set({ problem: undefined, unopened: undefined });
    try {
      const { url } = await this.#api.call('account.signIn', {});
      if (!mine()) return;
      this.#watch();
      this.#coming = true;
      void this.#read();
      const opened = await this.#open(url);
      if (mine()) this.#set({ busy: undefined, unopened: opened ? undefined : url });
    } catch (error) {
      // First what is true now: the service may have closed this app meanwhile.
      await this.#read();
      if (!mine()) return;
      const storage = error instanceof ApiError && error.code === 'unsupported';
      // Somebody who is signed in all the same has no problem, now or after a later sign-out.
      const out = this.status.getSnapshot().data?.state === 'out';
      this.#set({ busy: undefined, problem: !out ? undefined : storage ? 'storage' : 'signIn' });
    }
  }

  async #open(url: string): Promise<boolean> {
    if (!this.#bridge || !isHttps(url)) return false;
    return this.#bridge.openInBrowser(url).catch(() => false);
  }

  /** Opens a page of the website. False: it did not open. */
  openPage = (url: string): Promise<boolean> => this.#open(url);

  async cancel(): Promise<void> {
    const mine = this.#begin('cancel');
    if (!mine) return;
    this.#coming = false;
    await this.#api.call('account.cancel', {}).catch(() => {});
    await this.#read();
    if (mine()) this.#set({ busy: undefined, problem: undefined, unopened: undefined });
  }

  /** "Try again" where something is saved that does not open. */
  async check(): Promise<void> {
    const mine = this.#begin('check');
    if (!mine) return;
    await this.#api.call('account.refresh', {}).catch(() => {});
    await this.#read();
    if (mine()) this.#set({ busy: undefined });
  }

  async signOut(): Promise<void> {
    const mine = this.#begin('signOut');
    if (!mine) return;
    this.#coming = false;
    const failed = await this.#api.call('account.signOut', {}).then(
      () => false,
      () => true,
    );
    await this.#read();
    if (mine()) this.#set({ busy: undefined, problem: failed ? 'signOut' : undefined });
  }

  /** Somebody opened Settings. The daemon knows whether the service has to be asked, and says what changed. */
  look(): void {
    void this.#api.call('account.refresh', {}).catch(() => {});
  }

  #watch(): void {
    if (this.#watching) return;
    this.#watching = true;
    this.status.subscribe(() => {
      const { data, loading } = this.status.getSnapshot();
      if (!this.#coming || loading || data === undefined) return;
      if (data?.state === 'waiting' || data?.state === 'finishing') return;
      this.#coming = false;
      if (data?.state !== 'in') return;
      this.#set({ arrived: this.#here.arrived + 1 });
      this.#bridge?.comeForward();
    });
  }
}

const flows = new WeakMap<LiveApi, AccountFlow>();
export function accountFlow(api: LiveApi): AccountFlow {
  const flow = flows.get(api) ?? new AccountFlow(api);
  flows.set(api, flow);
  return flow;
}
