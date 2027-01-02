import { type AccountApi, readAccount, readOpen, readSelling, type View } from './api.ts';
import type { AccountStore, Kept } from './store.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** No question before this has passed after the first failure in a row, the second, and so on. Then always the last. */
const PAUSES = [MINUTE, 5 * MINUTE, 30 * MINUTE, DAY];

/**
 * Somebody who is signed in. `stale`: asked about since the last good answer. `shown`: newer details from the service that
 * could not be saved. They last until the app closes.
 */
export type SignedIn = Kept & { stale: boolean; shown?: View };

interface Host {
  api: AccountApi;
  store: AccountStore;
  /** This app, as the service names it. */
  client: string;
  now(): number;
  /** Aborted once the app closes. */
  stop: AbortSignal;
  /** Whether this is still the one who is signed in. */
  current(kept: SignedIn): boolean;
  /** The service no longer knows the session. */
  ended(): Promise<void>;
  changed(): void;
}

/**
 * When the service is asked, and what its answers change. Never at the start of the app and never by a timer: only when
 * somebody looks. A question is counted before it is sent, so closing the app in between does not make it free. Afterwards
 * the time of its answer counts. A clock that went back starts the pause anew.
 */
export class Questions {
  readonly #host: Host;
  /** The ones under way: one for the list, and one about the account. Who looks meanwhile shares them. */
  #listing?: Promise<void>;
  #asking?: { kept: SignedIn; done: Promise<void> };

  constructor(host: Host) {
    this.#host = host;
  }

  /** For the public list of open apps, at most once an hour. */
  list(): Promise<void> {
    this.#listing ??= this.#askList().finally(() => {
      this.#listing = undefined;
    });
    return this.#listing;
  }

  /** About the session, when the last good answer is a day old, or the account ID is not known here yet. */
  account(kept: SignedIn): Promise<void> {
    if (this.#asking?.kept !== kept) {
      const done = this.#askAccount(kept).finally(() => {
        if (this.#asking?.done === done) this.#asking = undefined;
      });
      this.#asking = { kept, done };
    }
    return this.#asking.done;
  }

  async #askList(): Promise<void> {
    const { api, store, client, now, stop } = this.#host;
    // The disk may give now what it did not give before, and then nothing has to be asked.
    await store.load().catch(() => {});
    let due = false;
    // Decided with what the disk gives for the note itself, which can be the first time that it does.
    await store.note(() => {
      const since = store.list ? now() - store.list.tried : HOUR;
      due = since >= HOUR;
      return due || since < 0 ? { list: { tried: now() } } : undefined;
    });
    if (!due || stop.aborted) return;
    const answer = await api.accounts(stop);
    const open = readOpen(answer, client);
    const selling = open === undefined ? undefined : readSelling(answer);
    await store.note({ list: { tried: now(), open, selling } });
  }

  async #askAccount(kept: SignedIn): Promise<void> {
    const { api, store, now, stop, current, changed } = this.#host;
    const { good, tried, failures } = store.asked;
    const note = (failed: number, at: number) => store.note({ asked: { good, tried: at, failures: failed } });
    const begun = now();
    const since = begun - (failures ? tried : good);
    if (failures && since < 0) return note(failures, begun);
    // A good answer from the future says nothing, so then the service is asked.
    const pause = failures ? PAUSES[Math.min(failures, PAUSES.length) - 1]! : kept.user ? DAY : 0;
    if (since >= 0 && since < pause) return;
    // Closing, or signed out meanwhile, perhaps in again: this is about an older session.
    const old = () => stop.aborted || !current(kept);
    await note(failures + 1, begun);
    if (old()) return;
    const answer = readAccount(await api.account(kept.session, stop));
    const at = now();
    if (old()) return;
    if (answer === 'out') return this.#host.ended();
    if (answer === 'keep') {
      kept.stale = true;
      await note(failures + 1, at);
    } else {
      const asked = { good: at, tried: at, failures: 0 };
      if (answer.email === kept.email && answer.way === kept.way && answer.user === kept.user) {
        Object.assign(kept, { shown: undefined, stale: false });
        await store.note({ asked });
      } else {
        // Saved together, or the last saved account stays and is asked about again in a day.
        const sealed = await store.seal({ session: kept.session, ...answer }).catch(() => null);
        if (old()) return;
        const saved = sealed && (await store.replace({ sealed, asked }));
        if (old()) return;
        if (saved) Object.assign(kept, answer, { shown: undefined, stale: false });
        else {
          const { user, ...shown } = answer;
          Object.assign(kept, { user, shown, stale: true });
          await note(PAUSES.length, at);
        }
      }
    }
    changed();
  }
}
