import type { AccountSubscription } from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import type { ConnectRoom } from '../remote/index.ts';
import type { AccountApi } from './api.ts';
import { type Installation, markOf } from './device.ts';
import { Places } from './proof.ts';
import type { SignedIn } from './questions.ts';
import type { AccountService, Purpose } from './service.ts';
import { type No, readDevices, readSubscription, type View } from './subscriptionApi.ts';

const HOUR = 60 * 60_000;

interface Deps {
  api: AccountApi;
  account: AccountService;
  room: ConnectRoom;
  installation: Installation;
  /** Null: a development build, which keeps nothing. */
  dataDir: string | null;
  now: () => number;
  random?: () => number;
  changed: () => void;
}

/** What gives access. Everything else gives none, or nobody knows. */
const works = ({ state }: View): boolean | null =>
  ['trial', 'active', 'grace', 'cancelled'].includes(state)
    ? true
    : state === 'none' || state === 'failed'
      ? false
      : null;

/**
 * The subscription of the account, for the window. Says nothing and asks nothing while the public list does not say that
 * something is sold. Asks when somebody looks, and when they come back from the browser. What has to go on without anybody
 * looking is in `Places`. Nothing is bought, changed or cancelled here: that is for the website.
 */
export class SubscriptionService {
  readonly #deps: Deps;
  readonly #stop = new AbortController();
  readonly places: Places;
  /** What was heard in this run. `at` 0: nothing yet. */
  #heard: { kept: SignedIn; view?: View; at: number; silent: boolean } | null = null;
  /** Somebody pressed Subscribe here. */
  #subscribing: SignedIn | null = null;
  /** How many looks have begun, and the last one that was answered. */
  #looks = 0;
  #latest = 0;
  #looking: { kept: SignedIn; fresh: boolean; done: Promise<void> } | null = null;

  constructor(deps: Deps) {
    this.#deps = deps;
    const { account, now } = deps;
    this.places = new Places({
      ...deps,
      random: deps.random ?? Math.random,
      now,
      stop: this.#stop.signal,
      kept: () => account.kept,
      selling: () => account.selling,
      notSelling: () => account.notSelling(),
      refused: (kept) => account.refused(kept),
      turned: () => void this.look(true),
    });
    account.onSignedIn = (kept, to) => this.#arrived(kept, to);
  }

  #about(kept: SignedIn) {
    if (this.#heard?.kept !== kept) this.#heard = { kept, at: 0, silent: false };
    return this.#heard;
  }

  async status(): Promise<AccountSubscription | null> {
    const { account } = this.#deps;
    await account.load();
    if (!account.selling) return null;
    // That opens what is saved, if nobody has looked before.
    await account.status();
    const { kept } = account;
    const nothing = {
      subscriptions: [],
      paying: null,
      devices: [],
      place: null,
      waiting: [],
      until: null,
      silent: false,
      subscribing: false,
    };
    if (!kept) return { state: 'out', ...nothing };
    const { view, silent } = this.#about(kept);
    const places = await this.places.status();
    const found = {
      ...nothing,
      state: view?.state ?? ('unread' as const),
      subscriptions: view?.subs ?? [],
      paying: view?.paying ?? null,
      silent,
      subscribing: this.#subscribing === kept,
    };
    if (!places) return found;
    const { self, phones, devices, waiting, ...rest } = places;
    return {
      ...found,
      ...rest,
      silent: silent || rest.silent,
      devices: devices.map(({ id, system, added }) => {
        const phone = phones.find(({ ref, before }) => id === ref || id === before);
        return {
          id,
          system,
          added,
          ...(phone && { name: phone.name }),
          ...(id === self && { here: true as const }),
        };
      }),
      waiting: waiting.map(({ deviceId, name }) => ({ deviceId, name })),
    };
  }

  /* ---------------- asking ---------------- */

  /** `fresh`: now, and whoever takes the money is asked again too. Otherwise at most once an hour. */
  async look(fresh: boolean): Promise<void> {
    const { account, now } = this.#deps;
    const { kept } = account;
    if (!kept?.user || !account.selling || this.#stop.signal.aborted) return;
    const since = now() - this.#about(kept).at;
    if (!fresh && since >= 0 && since < HOUR) return;
    // A question that is under way answers this one too, unless it asks for less.
    if (this.#looking?.kept === kept && (this.#looking.fresh || !fresh)) return this.#looking.done;
    const done = this.#look(kept, fresh).finally(() => {
      if (this.#looking?.done === done) this.#looking = null;
    });
    this.#looking = { kept, fresh, done };
    return done;
  }

  async #look(kept: SignedIn, fresh: boolean): Promise<void> {
    const { api, account, now, changed } = this.#deps;
    const mine = ++this.#looks;
    const before = this.places.heard;
    const view = readSubscription(await api.subscription(kept.session, fresh, this.#stop.signal));
    if (this.#stop.signal.aborted || account.kept !== kept) return;
    // A later question was answered first.
    if (mine < this.#latest) return;
    this.#latest = mine;
    const heard = this.#about(kept);
    if (typeof view === 'string') return this.#no(kept, view);
    Object.assign(heard, { view, at: now(), silent: false });
    const paid = works(view);
    if (paid && this.#subscribing === kept) this.#subscribing = null;
    changed();
    await this.places.learn(kept, paid, view.devices, before);
  }

  async #no(kept: SignedIn, no: No): Promise<void> {
    if (no === 'session') return this.#deps.account.refused(kept);
    if (no === 'route') return this.#deps.account.notSelling();
    this.#about(kept).silent = true;
    this.#deps.changed();
  }

  /** Somebody came back from the browser, or pressed Retry. */
  async check(): Promise<AccountSubscription | null> {
    await this.look(true);
    await this.places.again();
    return this.status();
  }

  /* ---------------- subscribing ---------------- */

  #arrived(kept: SignedIn, to?: Purpose): void {
    if (!to) return void this.look(false);
    if (to === 'subscribe') this.#subscribing = kept;
    void this.places.want(kept, true);
    // With `subscribe` nobody has paid yet. They come back to the app for that.
    if (to === 'connect') void this.look(true);
  }

  /** The page in the browser is for the account that this computer has. */
  async subscribe(): Promise<{ url: string }> {
    const { account, api, changed } = this.#deps;
    const { kept } = account;
    if (!kept?.user) return fail('conflict', 'Sign in first.');
    this.#subscribing = kept;
    changed();
    await this.places.want(kept, true);
    return { url: api.subscribeUrl(markOf(kept.user)) };
  }

  async cancel(): Promise<void> {
    const kept = this.#subscribing;
    if (!kept) return;
    this.#subscribing = null;
    this.#deps.changed();
    await this.places.want(kept, false);
  }

  /* ---------------- devices ---------------- */

  async add(deviceId?: string, replace?: string): Promise<AccountSubscription | null> {
    if (!this.#deps.account.kept?.user) return fail('conflict', 'Sign in first.');
    await this.places.add(deviceId, replace);
    return this.status();
  }

  async remove(id: string): Promise<AccountSubscription | null> {
    const { account, api } = this.#deps;
    const { kept } = account;
    if (!kept) return fail('conflict', 'Sign in first.');
    const before = this.places.heard;
    const devices = readDevices(await api.removeDevice(kept.session, id, this.#stop.signal));
    if (account.kept !== kept) return this.status();
    if (typeof devices !== 'string') await this.places.learn(kept, null, devices, before);
    else if (devices === 'session' || devices === 'route') await this.#no(kept, devices);
    else return fail('conflict', 'The device wasn’t removed. Check your internet connection and try again.');
    return this.status();
  }

  async stop(): Promise<void> {
    this.#stop.abort();
    await this.places.close();
  }
}
