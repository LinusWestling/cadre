import type { AccountStatus, DesktopBridge } from '@aieditor/shared';
import { ApiError } from '../../api/client.ts';
import { createLiveValue, type LiveApi, type LiveStore } from '../../api/live.ts';
import { desktop } from '../../state/desktop.ts';
import { type AccountHere, type AccountVisit, accountShown } from './logic.ts';

/** `undefined`: not read yet. `null`: this daemon has no account. */
export const accountStatus = createLiveValue({
  method: 'account.status',
  params: {},
  reloadOn: 'account.changed',
});

/** `subscribe`: somebody pays in the same browser page right after it. `connect`: they have paid already. */
export type SignInFor = 'subscribe' | 'connect';

type Bridge = Pick<DesktopBridge, 'openInBrowser' | 'comeForward'>;
/** So long a visit to the account section waits for the daemon before what is known decides. */
const LOOK_MS = 10_000;
const isHttps = (url: string) => URL.canParse(url) && new URL(url).protocol === 'https:';

/**
 * What somebody presses about the account, once per connection, so it goes on when its screen closes. The daemon decides
 * what a press leads to, and its status is what counts. Here is only what the status can't say: that a press is under
 * way, that a sign-in could not begin, that the browser did not open, and that a sign-in which began here has arrived.
 * Every press that ends one names its number, so an old button or question never ends another one.
 */
export class AccountFlow {
  readonly status: LiveStore<AccountStatus | null | undefined>;
  readonly #api: LiveApi;
  readonly #bridge: Bridge | undefined;
  #here: AccountHere = { arrived: 0 };
  /** Only the newest press may say what came of it. */
  #press = 0;
  /** What failed for this press or an earlier one is over, also if the daemon says so only later. */
  #over = 0;
  /** The sign-ins that began in this window and have not arrived, each with what it is for. One that was ended never does. */
  readonly #ours = new Map<number, SignInFor | undefined>();
  #watching = false;
  #page: 'account' | 'other' | null = null;
  #visits = 0;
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

  async signIn(to?: SignInFor): Promise<void> {
    const mine = this.#begin('signIn');
    if (!mine) return;
    const press = this.#press;
    this.#set({ problem: undefined, unopened: undefined });
    // Another window can sign in, and then this is over.
    this.#watch();
    try {
      const { url, number } = await this.#api.call('account.signIn', to ? { to } : {});
      this.#ours.set(number, to);
      void this.#read();
      // Something else was pressed meanwhile, about another one. This one waits with its own Cancel, or was ended by the
      // daemon if that was a newer Sign in.
      if (!mine()) return;
      const opened = await this.#open(url);
      if (mine()) this.#set({ busy: undefined, unopened: opened ? undefined : url });
    } catch (error) {
      // First what is true now: no account may be offered any more.
      await this.#read();
      if (!mine()) return;
      const storage = error instanceof ApiError && error.code === 'unsupported';
      const fails = press > this.#over && this.status.getSnapshot().data?.state === 'out';
      this.#set({ busy: undefined, problem: !fails ? undefined : storage ? 'storage' : 'signIn' });
    }
  }

  async #open(url: string): Promise<boolean> {
    if (!this.#bridge || !isHttps(url)) return false;
    return this.#bridge.openInBrowser(url).catch(() => false);
  }

  /** Opens a page of the website. False: it did not open. */
  openPage = (url: string): Promise<boolean> => this.#open(url);

  /** The last press wins, so one that is signed in by now is signed out of. */
  cancel = (number: number): Promise<void> => this.#end('cancel', number);
  signOut = (number: number): Promise<void> => this.#end('signOut', number);

  async #end(press: 'cancel' | 'signOut', number: number): Promise<void> {
    const mine = this.#begin(press);
    if (!mine) return;
    // Whether it worked, was over already or is still saved here: the status says it, and a lost connection says nothing.
    await this.#api.call('account.signOut', { number }).catch(() => {});
    await this.#read();
    if (mine()) this.#set({ busy: undefined, problem: undefined, unopened: undefined });
  }

  /** Signs out of this one, and asks for another. */
  async switchAccount(number: number): Promise<void> {
    await this.signOut(number);
    if (this.status.getSnapshot().data?.state === 'out') await this.signIn('connect');
  }

  /** "Try again" where something is saved that does not open. */
  async check(): Promise<void> {
    const mine = this.#begin('check');
    if (!mine) return;
    await this.#api.call('account.refresh', {}).catch(() => {});
    await this.#read();
    if (mine()) this.#set({ busy: undefined });
  }

  /**
   * The page of Settings that is open now. Opening Settings, and coming to its account section, makes the daemon look. It
   * knows whether the service has to be asked. Nothing else looks.
   */
  visit(page: 'account' | 'other' | null): void {
    const before = this.#page;
    if (page === before) return;
    this.#page = page;
    this.#visits++;
    this.#set({ visit: page === 'account' ? { settled: false, seen: false } : undefined });
    if (page === 'account') {
      this.#watch();
      this.#heard();
    }
    if (page === 'account' || before === null) void this.#look();
  }

  /** Asks once. An error, a lost connection and a daemon that takes too long are an end too: the next visit asks again. */
  async #look(): Promise<void> {
    const visit = this.#visits;
    const answered = this.#api
      .call('account.refresh', {})
      .catch(() => {})
      .then(() => this.status.reload())
      // Another read can have begun meanwhile. The newest one counts.
      .then(() => this.status.whenCurrent())
      .catch(() => {});
    await Promise.race([answered, new Promise((resolve) => setTimeout(resolve, LOOK_MS))]);
    if (visit === this.#visits) this.#onVisit({ settled: true });
  }

  #onVisit(change: Partial<AccountVisit>): void {
    const { visit } = this.#here;
    if (visit) this.#set({ visit: { ...visit, ...change } });
  }

  #watch(): void {
    if (this.#watching) return;
    this.#watching = true;
    this.status.subscribe(this.#heard);
  }

  #heard = (): void => {
    const { data } = this.status.getSnapshot();
    if (accountShown(data) && !this.#here.visit?.seen) this.#onVisit({ seen: true });
    if (!data) return;
    // Whoever signed in and wherever, what was pressed here before is over, also after a later sign-out. So it is where no
    // account is offered.
    if (data.state === 'in' || !data.available) {
      this.#over = this.#press;
      if (this.#here.problem) this.#set({ problem: undefined });
    }
    if (data.state !== 'in') return;
    // Only this one sign-in can have that number, whatever else was read, missed or is from before a lost connection.
    const to = this.#ours.get(data.number);
    if (!this.#ours.delete(data.number)) return;
    // They are about to pay, in the browser. This window stays where it is.
    if (to === 'subscribe') return;
    this.#set({ arrived: this.#here.arrived + 1 });
    this.#bridge?.comeForward();
  };
}

const flows = new WeakMap<LiveApi, AccountFlow>();
export function accountFlow(api: LiveApi): AccountFlow {
  const flow = flows.get(api) ?? new AccountFlow(api);
  flows.set(api, flow);
  return flow;
}
