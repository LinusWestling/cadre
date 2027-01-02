import { createHash, randomBytes, randomInt } from 'node:crypto';
import { type AccountStatus, APP_SLUG, type ErrorCode, isBeta } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import type { Sealer } from '../remote/index.ts';
import { AccountApi, readGrant } from './api.ts';
import { type Listener, listen } from './listener.ts';
import { Questions, type SignedIn } from './questions.ts';
import { AccountStore } from './store.ts';

/** What the process hosting the daemon supplies. Never from an RPC, the renderer or the environment. */
export interface AccountDeps {
  /** `memory`: a development build. It forgets the session when it stops. */
  vault: Sealer | 'memory';
  /** A local service and other clocks, for tests. `elapsed` is the one that nobody can set. */
  fetch?: typeof fetch;
  origin?: string;
  now?: () => number;
  elapsed?: () => number;
  /** Between 0 and 1, so that not everybody asks at the same time. */
  random?: () => number;
}

/** `subscribe`: the page goes on to the plans. `connect`: to use a subscription that is there already. */
export type Purpose = 'subscribe' | 'connect';

/** How long closing the app waits for the service to hear that somebody signed out. */
const FAREWELL_MS = 1500;
/** And before that, for the disk. Together less than the desktop app gives the daemon to close. */
const DISK_MS = 3000;

/** One press of Sign in, once it may go on. It counts only while it is the service's current one. */
interface Attempt {
  number: number;
  verifier: string;
  state: string;
  listener?: Listener;
  url?: string;
  finishing?: true;
  /** What it is for, if more than signing in. */
  to?: Purpose;
  /** Received and not being saved. Whoever drops the attempt ends it at the service. */
  session?: string;
}

/** A sign-in that is being saved. `left`: somebody signed out of it meanwhile, and the service was told. */
interface Saving {
  number: number;
  session: string;
  left?: true;
}

const secret = () => randomBytes(32).toString('base64url');

/**
 * The account on this computer: one sign-in at a time, the session, and when the service is asked about it. Whatever the
 * service does or does not answer, nothing else in the app waits for it or changes.
 *
 * The order: each press of Sign in takes a number before it waits for anything, and that ends the sign-in before it. It
 * keeps the number until nothing of it is left here, and what somebody presses names it. So a press never hits another
 * sign-in than the one it was about, and the last press about one wins, wherever it is. What is saved is opened, replaced
 * and removed in turns.
 */
export class AccountService {
  readonly #api: AccountApi;
  readonly #store: AccountStore;
  readonly #deps: AccountDeps;
  readonly #ctx: DaemonContext;
  readonly #client: string;

  /** The newest number. They begin anywhere, so that a window never takes one for one of an earlier daemon. */
  #number = randomInt(1, 2 ** 40);
  #turns: Promise<unknown> = Promise.resolve();
  /** Never both: nobody signs in over somebody, and nothing is opened while a sign-in goes on. */
  #kept: SignedIn | null = null;
  #attempt: Attempt | null = null;
  #saving: Saving | undefined;
  /** The number of what the disk has: `kept`, what is `locked`, or what somebody signed out of and is `leaving`. */
  #disk = this.#number;
  /** `stuck`: the disk refused to remove it. */
  #leaving: 'busy' | 'stuck' | undefined;
  #why: 'unfinished' | 'ended' | undefined;
  /** What is saved is not open. It stays where it is until a new session is saved or somebody signs out. */
  #locked = true;
  /** How often that was tried. */
  #tries = 0;
  readonly #questions: Questions;
  #closed = false;
  readonly #stop = new AbortController();
  readonly #stopped = new Promise<never>((_, reject) => {
    this.#stop.signal.addEventListener('abort', reject);
  });
  readonly #farewell = new AbortController();
  /** Somebody signed in on this computer just now, for more than that. */
  onPurpose?: (kept: SignedIn, to: Purpose) => void;
  /** A session can still arrive with these, or ends with them. Closing waits for them. */
  readonly #pending = new Set<Promise<unknown>>();

  constructor(deps: AccountDeps, ctx: DaemonContext) {
    this.#api = new AccountApi(deps.fetch, deps.origin);
    this.#store = new AccountStore(deps.vault, ctx.config.dataDir, () => {
      if (this.#leaving === 'stuck' && !this.#store.owed) this.#leaving = undefined;
      // Before the first look is over, the window has read nothing that could change.
      if (this.#tries) this.#changed();
    });
    this.#deps = deps;
    this.#ctx = ctx;
    this.#client = `${APP_SLUG}-desktop${isBeta(ctx.config.version) ? '-beta' : ''}`;
    this.#stopped.catch(() => {});
    this.#questions = new Questions({
      api: this.#api,
      store: this.#store,
      client: this.#client,
      now: this.#now,
      stop: this.#stop.signal,
      current: (kept) => this.#kept === kept,
      ended: () => this.#ended(),
      changed: () => this.#changed(),
    });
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
    const [attempt, saving, number] = [this.#attempt, this.#saving, this.#disk];
    // Before any sign-in since: until that one is on the disk, it must not hide what is still saved there.
    if (this.#leaving) return { state: 'leaving', number, stuck: this.#leaving === 'stuck', available };
    if (saving?.left) return { state: 'leaving', number: saving.number, stuck: false, available };
    const coming = saving ?? (attempt?.finishing && attempt);
    if (coming) return { state: 'finishing', number: coming.number, available };
    if (attempt?.url) return { state: 'waiting', number: attempt.number, url: attempt.url, available };
    if (this.#kept) {
      const { stale, shown } = this.#kept;
      const { email, way } = shown ?? this.#kept;
      const checkedAt = this.#store.asked.good;
      return { state: 'in', number, email, way, checkedAt, stale, available };
    }
    // Before what became of a sign-in since: it is still here, and only its number removes it.
    if (this.#locked) return { state: 'out', why: 'locked', number, available };
    return { state: 'out', ...(this.#why && { why: this.#why }), available };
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

  /** The one that is being saved ends too. The service hears it now, and once. Its save is finished and then removed. */
  #takeBack(): void {
    const saving = this.#saving;
    if (!saving || saving.left) return;
    saving.left = true;
    this.#end(saving.session);
    this.#changed();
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
    await this.#store.finishRemoval();
    if (!this.#locked || this.#tries > tries || this.#closed) return;
    if (this.#attempt && !this.#leaving) return;
    try {
      // The system can ask the person for a password. Closing the app does not wait for that.
      const kept = await Promise.race([this.#store.open(this.#stop.signal), this.#stopped]);
      this.#locked = false;
      // Signed out of already. Only the service still has to hear it.
      if (kept && this.#leaving) this.#end(kept.session);
      else this.#kept = kept && { ...kept, stale: this.#store.asked.failures > 0 };
      if (this.#tries && !this.#leaving) this.#changed();
    } catch {
      this.#ctx.log.warn('the saved account could not be opened');
    }
    this.#tries++;
  }

  /* ---------------- signing in ---------------- */

  async signIn(to?: Purpose): Promise<{ url: string; number: number }> {
    if (this.#closed) return fail('conflict', 'The app is closing.');
    const number = this.#next();
    this.#takeBack();
    const tries = this.#tries;
    const attempt: Attempt = { number, verifier: secret(), state: secret(), to };
    const gone = () => fail('conflict', 'This sign-in was cancelled.');
    await this.#inTurn(async () => {
      // What somebody is leaving goes first. If the disk refuses, nobody signs in, and every window still sees it.
      await this.#remove(this.#disk, tries);
      await this.#look(tries);
      if (number !== this.#number) return gone();
      if (this.#kept) return fail('conflict', 'Somebody is signed in on this computer. Sign out first.');
      if (!this.#store.readable) return fail('conflict', 'The saved account can’t be read now. Try again.');
      if (!this.#store.available) return fail('conflict', 'Signing in isn’t available yet.');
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
    const fields = {
      client: this.#client,
      system: { darwin: 'macos', win32: 'windows' }[process.platform as string] ?? 'linux',
      redirect,
      challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
      state: attempt.state,
    };
    attempt.url = this.#api.loginUrl(fields, to === 'subscribe' ? 'subscribe' : 'login');
    this.#changed();
    return { url: attempt.url, number };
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
    const { session, person } = readGrant(await this.#awaited(this.#api.token(grant, this.#stop.signal)));
    const good = this.#now();
    if (!session) return this.#failed(attempt);
    if (this.#attempt !== attempt) return this.#end(session);
    attempt.session = session;
    if (!person) return this.#failed(attempt);
    const kept = { ...person, session };
    // The system can ask the person for a password here. Cancel still works meanwhile.
    const sealed = await this.#store.seal(kept).catch(() => null);
    if (!sealed) return this.#failed(attempt);
    await this.#inTurn(async () => {
      if (this.#attempt !== attempt) return;
      const { number } = attempt;
      const saving: Saving = { number, session };
      this.#attempt = null;
      this.#saving = saving;
      const asked = { good, tried: good, failures: 0 };
      const saved = await this.#store.replace({ sealed, asked }, { signIn: true });
      this.#saving = undefined;
      if (saved) {
        this.#disk = number;
        this.#locked = false;
        this.#leaving = saving.left && 'busy';
        if (!saving.left) {
          this.#kept = { ...kept, stale: false };
          if (attempt.to) this.onPurpose?.(this.#kept, attempt.to);
        }
      } else if (!saving.left) {
        this.#end(session);
        this.#why = 'unfinished';
      }
      this.#changed();
    });
  }

  /** It did not finish. A later action has already said what comes instead. */
  #failed(attempt: Attempt): void {
    if (this.#attempt !== attempt) return;
    this.#why = 'unfinished';
    this.#next();
  }

  /* ---------------- signing out ---------------- */

  /**
   * Ends the sign-in with this number, wherever it is. The service hears it at once, and the window too. Neither waits for
   * the disk, which can be slow or busy.
   */
  async signOut(number: number): Promise<AccountStatus> {
    if (this.#closed) return fail('conflict', 'The app is closing.');
    const tries = this.#tries;
    // Nothing of it is on the disk yet.
    if (this.#attempt?.number === number) {
      this.#next();
      return this.#status();
    }
    const kept = this.#kept;
    if (this.#saving?.number === number) this.#takeBack();
    else if (this.#disk === number && (kept || this.#locked || this.#leaving)) {
      if (kept) this.#end(kept.session);
      this.#kept = null;
      this.#why = undefined;
      if (!this.#leaving) {
        this.#leaving = 'busy';
        this.#changed();
      }
    } else return fail('conflict', 'This sign-in is over.');
    await this.#inTurn(() => this.#remove(number, tries));
    return this.#status();
  }

  async #remove(number: number, tries: number): Promise<void> {
    // Its save failed, a newer one took its place, or it was removed already.
    if (this.#disk !== number || !this.#leaving) return;
    await this.#look(tries);
    if (!this.#leaving) return;
    this.#locked = false;
    await this.#store.remove();
    const left = this.#store.owed ? 'stuck' : undefined;
    if (left !== this.#leaving) {
      this.#leaving = left;
      this.#changed();
    }
    if (left)
      fail('conflict', 'You are signed out, but that could not be saved on this computer. Try again.');
  }

  /** The service ended it. If the disk keeps the session, it is worth nothing and goes with the next write. */
  async #ended(): Promise<void> {
    this.#kept = null;
    this.#why = 'ended';
    if (!(await this.#store.remove())) this.#ctx.log.warn('the ended account could not be removed');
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

  /** Somebody looks: opens what is saved, and asks the service if it is time. */
  async refresh(): Promise<AccountStatus> {
    const tries = this.#tries;
    await this.#inTurn(() => this.#look(tries));
    if (this.#closed) return this.#status();
    const listing = this.#questions.list();
    if (!this.#store.readable) {
      // That reads the disk again. What it gives then counts for the account too.
      await listing;
      const again = this.#tries;
      if (this.#store.readable) await this.#inTurn(() => this.#look(again));
    }
    await Promise.all([listing, !this.#closed && this.#kept && this.#questions.account(this.#kept)]);
    return this.#status();
  }

  /* ---------------- for the subscription ---------------- */

  /** Who is signed in, as far as that was opened. The same object as long as it is the same sign-in. */
  get kept(): SignedIn | null {
    return this.#closed ? null : this.#kept;
  }
  /** Whether the public list says that something is sold. */
  get selling(): boolean {
    return this.#store.selling;
  }
  /** The service knows nothing of a subscription, whatever the list said. The next list says more. */
  async notSelling(): Promise<void> {
    await this.#store.note(() => {
      const { list } = this.#store;
      return list ? { list: { ...list, selling: false } } : undefined;
    });
  }
  /** The service no longer knows this session, or not for this. A new sign-in is the way on for both. */
  async refused(kept: SignedIn): Promise<void> {
    if (this.#kept === kept) await this.#ended();
  }
  /** Reads what is known without asking anybody, and never opens the protected storage. */
  load = (): Promise<void> => this.#store.load().catch(() => {});

  /* ---------------- closing ---------------- */

  /** A save that has begun and every sign-out are finished, unless the disk hangs. Nothing starts afterwards. */
  async stop(): Promise<void> {
    this.#closed = true;
    this.#next();
    this.#stop.abort();
    this.#store.close();
    const enough = new Promise((resolve) => setTimeout(resolve, DISK_MS).unref());
    await Promise.race([this.#turns.then(() => this.#store.settled()), enough]);
    const timer = setTimeout(() => this.#farewell.abort(), FAREWELL_MS);
    while (this.#pending.size) await Promise.allSettled(this.#pending);
    clearTimeout(timer);
    this.#farewell.abort();
  }
}
