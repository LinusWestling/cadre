import { createHash, randomBytes } from 'node:crypto';
import { type AccountStatus, APP_SLUG, type ErrorCode, isBeta, releaseName } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import type { Sealer } from '../remote/index.ts';
import { AccountApi, readAccount, readGrant, readOpen, type View } from './api.ts';
import { type Listener, listen } from './listener.ts';
import { AccountStore, type Kept } from './store.ts';

/** What the process hosting the daemon supplies. Never from an RPC, the renderer or the environment. */
export interface AccountDeps {
  /** `memory`: a development build. It forgets the session when it stops. */
  vault: Sealer | 'memory';
  /** A local service and other clocks, for tests. `elapsed` is the one that nobody can set. */
  fetch?: typeof fetch;
  origin?: string;
  now?: () => number;
  elapsed?: () => number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** No question before this has passed after the first failure in a row, the second, and so on. Then always the last. */
const PAUSES = [MINUTE, 5 * MINUTE, 30 * MINUTE, DAY];
/** How long closing the app waits for the service to hear that somebody signed out. */
const FAREWELL_MS = 1500;
/** And before that, for the disk. Together less than the desktop app gives the daemon to close. */
const DISK_MS = 3000;

/** One press of Sign in, once it may go on. It counts only while it is the service's current one. */
interface Attempt {
  verifier: string;
  state: string;
  listener?: Listener;
  url?: string;
  finishing?: true;
  /** Received and not being saved. Whoever drops the attempt ends it at the service. */
  session?: string;
}

/** `shown`: newer details from the service that could not be saved. They last until the app closes. */
type SignedIn = Kept & { shown?: View };

const secret = () => randomBytes(32).toString('base64url');

/**
 * The account on this computer: one sign-in at a time, the session, and when the service is asked about it. Whatever the
 * service does or does not answer, nothing else in the app waits for it or changes.
 *
 * The order: each sign-in, cancel, sign-out and stop takes a number before it waits for anything, and that ends the
 * sign-in before it, wherever it is. What is saved is opened, replaced and removed in turns. So a sign-in whose save has
 * begun can't be cancelled any more, and a sign-out after it removes what it saved.
 */
export class AccountService {
  readonly #api: AccountApi;
  readonly #store: AccountStore;
  readonly #deps: AccountDeps;
  readonly #ctx: DaemonContext;
  readonly #client: string;

  #number = 0;
  #turns: Promise<unknown> = Promise.resolve();
  /** Never both: nobody signs in over somebody, and nothing is opened while a sign-in goes on. */
  #kept: SignedIn | null = null;
  #attempt: Attempt | null = null;
  /** The session that is being saved. Empty once somebody signed out meanwhile and the service was told. */
  #saving?: string;
  #why: 'unfinished' | 'ended' | undefined;
  /** What is saved is not open. It stays where it is until a new session is saved or somebody signs out. */
  #locked = true;
  /** How often that was tried. */
  #tries = 0;
  #stale = false;
  /** The questions under way: one for the list, and one about `kept`. */
  #listing?: Promise<void>;
  #asking?: { kept: SignedIn; done: Promise<void> };
  #closed = false;
  readonly #stop = new AbortController();
  readonly #stopped = new Promise<never>((_, reject) => {
    this.#stop.signal.addEventListener('abort', reject);
  });
  readonly #farewell = new AbortController();
  /** A session can still arrive with these, or ends with them. Closing waits for them. */
  readonly #pending = new Set<Promise<unknown>>();

  constructor(deps: AccountDeps, ctx: DaemonContext) {
    this.#api = new AccountApi(deps.fetch, deps.origin);
    // Before the first look is over, the window has read nothing that could change.
    this.#store = new AccountStore(deps.vault, ctx.config.dataDir, () => this.#tries && this.#changed());
    this.#deps = deps;
    this.#ctx = ctx;
    this.#client = `${APP_SLUG}-desktop${isBeta(ctx.config.version) ? '-beta' : ''}`;
    this.#stopped.catch(() => {});
  }

  #now = () => (this.#deps.now ?? Date.now)();

  /* ---------------- what the window sees ---------------- */

  async status(): Promise<AccountStatus> {
    if (!this.#tries) await this.#inTurn(() => this.#look(0));
    return this.#status();
  }

  #status(): AccountStatus {
    this.#attempt?.listener?.check();
    const { available } = this.#store;
    if (this.#kept) {
      const { email, way } = this.#kept.shown ?? this.#kept;
      return { state: 'in', email, way, checkedAt: this.#store.asked.good, stale: this.#stale, available };
    }
    if (this.#saving !== undefined || this.#attempt?.finishing) return { state: 'finishing', available };
    if (this.#attempt?.url) return { state: 'waiting', url: this.#attempt.url, available };
    const why = this.#why ?? (this.#locked ? 'locked' : undefined);
    return { state: 'out', ...(why ? { why } : {}), available };
  }

  #changed(): void {
    if (!this.#closed) this.#ctx.bus.emit('account.changed', null);
  }

  /* ---------------- the order ---------------- */

  /** Afterwards nothing listens for the sign-in before, and whatever still arrives for it is given back. */
  #next(): number {
    const attempt = this.#attempt;
    this.#attempt = null;
    attempt?.listener?.close();
    if (attempt?.session) this.#end(attempt.session);
    if (attempt) this.#changed();
    return ++this.#number;
  }

  #inTurn<T>(run: () => Promise<T>): Promise<T> {
    const turn = this.#turns.then(run);
    this.#turns = turn.catch(() => {});
    return turn;
  }

  /**
   * Opens what is saved, in its turn and not before the first call from the window, so an app without an account never
   * opens the protected storage. After a failure, an action tries again if nobody did since it began (`tries`). What
   * somebody signed out of is removed first, if the disk refused that before, and never opened.
   */
  async #look(tries: number): Promise<void> {
    if (!this.#closed) await this.#store.finishRemoval();
    if (!this.#locked || this.#tries > tries || this.#attempt || this.#closed) return;
    try {
      // The system can ask the person for a password. Closing the app does not wait for that.
      this.#kept = await Promise.race([this.#store.open(this.#stop.signal), this.#stopped]);
      this.#stale = this.#store.asked.failures > 0;
      this.#locked = false;
      if (this.#tries) this.#changed();
    } catch {
      this.#ctx.log.warn('the saved account could not be opened');
    }
    this.#tries++;
  }

  /* ---------------- signing in ---------------- */

  async signIn(): Promise<{ url: string }> {
    if (this.#closed) return fail('conflict', 'The app is closing.');
    const number = this.#next();
    const tries = this.#tries;
    const attempt: Attempt = { verifier: secret(), state: secret() };
    const gone = () => fail('conflict', 'This sign-in was cancelled.');
    await this.#inTurn(async () => {
      await this.#look(tries);
      if (number !== this.#number) return gone();
      if (this.#kept) return fail('conflict', 'Somebody is signed in on this computer. Sign out first.');
      if (!this.#store.readable) return fail('conflict', 'The saved account can’t be read now. Try again.');
      if (!this.#store.available) return fail('unsupported', 'Signing in isn’t available yet.');
      this.#attempt = attempt;
      this.#why = undefined;
      this.#changed();
    });
    const step = async <T>(work: Promise<T>, code: ErrorCode, why: string): Promise<T> => {
      const [done] = await Promise.allSettled([work]);
      if (this.#attempt !== attempt) return gone();
      if (done.status === 'fulfilled') return done.value;
      this.#failed(attempt);
      return fail(code, why);
    };
    await step(
      this.#store.seal('check'),
      'unsupported',
      'This computer has no unlocked password store, so the account cannot be kept safely.',
    );
    const listening = listen({
      name: releaseName(this.#ctx.config.version),
      state: attempt.state,
      take: (code) => void this.#finish(attempt, code),
      late: () => this.#failed(attempt),
      elapsed: this.#deps.elapsed,
    }).then((listener) => {
      attempt.listener = listener;
      if (this.#attempt !== attempt) listener.close();
      return listener.redirect;
    });
    const redirect = await step(listening, 'conflict', 'Sign-in could not start. Try again.');
    attempt.url = this.#api.loginUrl({
      client: this.#client,
      system: { darwin: 'macos', win32: 'windows' }[process.platform as string] ?? 'linux',
      redirect,
      challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
      state: attempt.state,
    });
    this.#changed();
    return { url: attempt.url };
  }

  /** The browser brought the code. Nobody is signed in before the session is on disk. */
  async #finish(attempt: Attempt, code: string): Promise<void> {
    if (this.#attempt !== attempt) return;
    attempt.finishing = true;
    this.#changed();
    const grant = {
      client: this.#client,
      redirect: attempt.listener!.redirect,
      code,
      verifier: attempt.verifier,
    };
    const { session, view } = readGrant(await this.#awaited(this.#api.token(grant, this.#stop.signal)));
    const good = this.#now();
    if (!session) return this.#failed(attempt);
    if (this.#attempt !== attempt) return this.#end(session);
    attempt.session = session;
    if (!view) return this.#failed(attempt);
    const kept = { ...view, session };
    // The system can ask the person for a password here. Cancel still works meanwhile.
    const sealed = await this.#store.seal(kept).catch(() => null);
    if (!sealed) return this.#failed(attempt);
    await this.#inTurn(async () => {
      if (this.#attempt !== attempt) return;
      this.#attempt = null;
      this.#saving = session;
      if (await this.#store.replace({ sealed, asked: { good, tried: good, failures: 0 } })) {
        this.#kept = kept;
        this.#stale = false;
        this.#locked = false;
      } else {
        if (this.#saving) this.#end(session);
        this.#why = 'unfinished';
      }
      this.#saving = undefined;
      this.#changed();
    });
  }

  /** It did not finish. A later action has already said what comes instead. */
  #failed(attempt: Attempt): void {
    if (this.#attempt !== attempt) return;
    this.#why = 'unfinished';
    this.#next();
  }

  async cancel(): Promise<AccountStatus> {
    this.#next();
    await this.#inTurn(() => this.#look(0));
    return this.#status();
  }

  /* ---------------- signing out ---------------- */

  /** The service hears it at once, and the window too. Neither waits for the disk, which can be slow or busy. */
  async signOut(): Promise<AccountStatus> {
    if (this.#closed) return fail('conflict', 'The app is closing.');
    this.#next();
    const tries = this.#tries;
    const known = this.#kept?.session ?? this.#saving;
    if (known) this.#end(known);
    if (this.#saving) this.#saving = '';
    await this.#inTurn(async () => {
      await this.#look(tries);
      // Opened or saved since.
      if (this.#kept && this.#kept.session !== known) this.#end(this.#kept.session);
      if (this.#kept || this.#why || this.#locked) this.#out();
      if (!(await this.#store.remove()))
        fail('conflict', 'You are signed out, but that could not be saved on this computer. Try again.');
    });
    return this.#status();
  }

  #out(): void {
    this.#kept = null;
    this.#why = undefined;
    this.#locked = false;
    this.#changed();
  }

  /** Tells the service once. If it does not hear, the session stays in the person's list on the website. */
  #end(session: string): void {
    void this.#awaited(this.#api.end(session, this.#farewell.signal));
  }

  #awaited<T>(request: Promise<T>): Promise<T> {
    this.#pending.add(request);
    void request.finally(() => this.#pending.delete(request));
    return request;
  }

  /* ---------------- asking ---------------- */

  /**
   * Never at the start of the app and never by a timer: only when somebody looks. A question is counted before it is
   * sent, so closing the app in between does not make it free. Afterwards the time of its answer counts. A clock that
   * went back starts the pause anew.
   */
  async refresh(): Promise<AccountStatus> {
    const tries = this.#tries;
    await this.#inTurn(() => this.#look(tries));
    if (this.#closed) return this.#status();
    this.#listing ??= this.#askList().finally(() => {
      this.#listing = undefined;
    });
    const kept = this.#kept;
    if (kept && this.#asking?.kept !== kept) {
      const done = this.#askAccount(kept).finally(() => {
        if (this.#asking?.done === done) this.#asking = undefined;
      });
      this.#asking = { kept, done };
    }
    await Promise.all([this.#listing, kept && this.#asking?.done]);
    return this.#status();
  }

  async #askList(): Promise<void> {
    // The disk may give now what it did not give before, and then nothing has to be asked.
    await this.#store.load().catch(() => {});
    const { list } = this.#store;
    const note = (open?: boolean) => this.#store.note({ list: { tried: this.#now(), open } });
    const since = list ? this.#now() - list.tried : HOUR;
    if (since < 0) return note();
    if (since < HOUR) return;
    await note();
    const open = readOpen(await this.#api.accounts(this.#stop.signal), this.#client);
    if (!this.#closed) await note(open);
  }

  async #askAccount(kept: SignedIn): Promise<void> {
    const { good, tried, failures } = this.#store.asked;
    const note = (failed: number) =>
      this.#store.note({ asked: { good, tried: this.#now(), failures: failed } });
    const since = this.#now() - (failures ? tried : good);
    if (failures && since < 0) return note(failures);
    // A good answer from the future says nothing, so then the service is asked.
    if (since >= 0 && since < (failures ? PAUSES[Math.min(failures, PAUSES.length) - 1]! : DAY)) return;
    // Closing, or signed out meanwhile, perhaps in again: this is about an older session.
    const old = () => this.#closed || this.#kept !== kept;
    await note(failures + 1);
    if (old()) return;
    const answer = readAccount(await this.#api.account(kept.session, this.#stop.signal));
    if (old()) return;
    const at = this.#now();
    if (answer === 'keep') {
      this.#stale = true;
      await note(failures + 1);
    } else if (answer === 'out') {
      this.#kept = null;
      this.#why = 'ended';
      if (!(await this.#store.remove())) this.#ctx.log.warn('the ended account could not be removed');
    } else {
      const asked = { good: at, tried: at, failures: 0 };
      if (answer.email === kept.email && answer.way === kept.way) {
        [kept.shown, this.#stale] = [undefined, false];
        await this.#store.note({ asked });
      } else {
        // Saved together, or the last saved account stays and is asked about again in a day.
        const next = { session: kept.session, ...answer };
        const sealed = await this.#store.seal(next).catch(() => null);
        if (old()) return;
        const saved = sealed && (await this.#store.replace({ sealed, asked }));
        if (old()) return;
        if (saved) [this.#kept, this.#stale] = [next, false];
        else {
          [kept.shown, this.#stale] = [answer, true];
          await note(PAUSES.length);
        }
      }
    }
    this.#changed();
  }

  /* ---------------- closing ---------------- */

  /** A save that has begun and every sign-out are finished, unless the disk hangs. Nothing starts afterwards. */
  async stop(): Promise<void> {
    this.#closed = true;
    this.#next();
    this.#stop.abort();
    const enough = new Promise((resolve) => setTimeout(resolve, DISK_MS).unref());
    await Promise.race([this.#turns.then(() => this.#store.settled()), enough]);
    const timer = setTimeout(() => this.#farewell.abort(), FAREWELL_MS);
    while (this.#pending.size) await Promise.allSettled(this.#pending);
    clearTimeout(timer);
    this.#farewell.abort();
  }
}
