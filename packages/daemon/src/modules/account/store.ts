import path from 'node:path';
import { z } from 'zod';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import type { Sealer } from '../remote/index.ts';
import { ticket, user, view } from './api.ts';

const FILE = 'account.json';

/** An earlier version kept no `user`. The next answer about the account brings it. */
const secret = view.extend({ session: ticket, user: user.optional() });
/** The session and what is shown of its account. Always saved together. */
export type Kept = z.infer<typeof secret>;

/** Stands for a record that is not ours. It never opens, and only a new session or a removal is written over it. */
const FOREIGN = '';
const EMPTY = { sealed: null, asked: { good: 0, tried: 0, failures: 0 }, list: null };

const time = z.number().nonnegative();
/** Each part is read by itself: a time that is not one only means that the service is asked sooner. */
const record = z
  .object({
    /** `Kept`, as only the system's protected storage can read it. */
    sealed: z.string().nullable().catch(FOREIGN),
    /** The last good answer about the session, the last question, and how many failed in a row since. */
    asked: z.object({ good: time, tried: time, failures: z.int().nonnegative() }).catch(EMPTY.asked),
    /** The last look at the list of open apps, and whether it named this one. No `open`: no usable list so far. */
    list: z
      .object({ tried: time, open: z.boolean().optional(), selling: z.boolean().optional() })
      .nullable()
      .catch(null),
  })
  .catch({ ...EMPTY, sealed: FOREIGN });
type Saved = z.infer<typeof record>;
type Notes = Partial<Omit<Saved, 'sealed'>>;

/** A look at the list that brought none leaves what was known before. */
const merged = <T extends Partial<Saved>>(known: T, change: Partial<Saved>): T => {
  const list = change.list && {
    ...change.list,
    open: change.list.open ?? known.list?.open,
    // Written only if it is so. Until something is sold, the file stays as it was.
    selling: (change.list.selling ?? known.list?.selling) || undefined,
  };
  return { ...known, ...change, ...(list && { list }) };
};

/**
 * `<dataDir>/account.json`, and its only writer. Sealed: the session, the account ID, and the address and way shown with
 * it. Not sealed: times, counts and what the list says (whether it names this app, and whether something is sold). A development build shares the installed app's data
 * folder, so it passes `memory` and never touches the file.
 */
export class AccountStore {
  readonly #file: string | null;
  readonly #sealer: Sealer | null;
  /** What should be on disk. Until the file is read, only what was decided since. Each write carries all of it. */
  #saved: Partial<Saved> = {};
  #read = false;
  /** The session was removed, and the disk may still have it. */
  #owed = false;
  #closed = false;
  #writes: Promise<unknown> = Promise.resolve();
  /** The reads that began beside them, each with the removal it makes up for. */
  #reads: Promise<unknown> = Promise.resolve();
  readonly #news: () => void;

  /** `news`: called each time `available` or `selling` changes, whatever changed it, and when a removal is made up for. */
  constructor(vault: Sealer | 'memory', dataDir: string, news: () => void) {
    this.#news = news;
    this.#sealer = vault === 'memory' ? null : vault;
    this.#file = vault === 'memory' ? null : path.join(dataDir, FILE);
  }

  get asked(): Saved['asked'] {
    return this.#saved.asked ?? EMPTY.asked;
  }
  get list(): Saved['list'] {
    return this.#saved.list ?? null;
  }
  /** Whether the public list names this app, as far as is known. */
  get available(): boolean {
    return this.list?.open ?? false;
  }
  /** Whether the same list says that something is sold. */
  get selling(): boolean {
    return this.list?.selling ?? false;
  }
  /** What was removed is still on disk, because it refused. */
  get owed(): boolean {
    return this.#owed;
  }
  /** False: the disk did not give the file. Nothing is written until it does. */
  get readable(): boolean {
    return this.#read;
  }

  /**
   * The app closes. From here on no note is written and no read starts, also none that waits for its turn. Only a sign-in
   * that is being saved and a removal still go on, and a read that has begun makes up for a removal that is owed.
   */
  close(): void {
    this.#closed = true;
  }

  /**
   * Rejects when the disk does not give the file, and the next use tries again. Reads beside the turns of `#write`, so one
   * that hangs holds up none of them. Only a removal that is owed by then takes a turn, also after `close`.
   */
  async load(): Promise<void> {
    if (!this.#read && !this.#closed) {
      const reading = this.#load().then(
        () => this.#owed && this.#write(() => undefined, false, true),
        () => {},
      );
      this.#reads = Promise.all([this.#reads, reading]);
      await reading;
    }
    if (!this.#read) throw new Error('The account file could not be read');
  }

  /** Only a file that is not there counts as empty. Any other failure rejects. The first of two reads at once counts. */
  async #load(): Promise<void> {
    if (this.#read) return;
    const data = this.#file
      ? await readJson<unknown>(this.#file, EMPTY).catch((error: unknown) => {
          if (error instanceof SyntaxError) return undefined;
          throw error;
        })
      : EMPTY;
    if (this.#read) return;
    this.#read = true;
    this.#keep(merged(record.parse(data), this.#saved));
  }

  #keep(saved: Partial<Saved>): void {
    const before = [this.available, this.selling].join();
    this.#saved = saved;
    if ([this.available, this.selling].join() !== before) this.#news();
  }

  /**
   * Null: nobody is signed in. Rejects when something is saved that can't be read or does not open. After `stop` it does
   * not ask the system any more.
   */
  async open(stop: AbortSignal): Promise<Kept | null> {
    await this.load();
    stop.throwIfAborted();
    const { sealed = null } = this.#saved;
    if (sealed === null) return null;
    if (sealed === FOREIGN) throw new Error('Not an account record');
    return secret.parse(JSON.parse(this.#sealer ? await this.#sealer.open(sealed) : sealed));
  }

  /** Rejects when this computer has no protected storage, or it is locked. */
  async seal(kept: Kept | 'check'): Promise<string> {
    const plain = JSON.stringify(kept);
    return this.#sealer ? this.#sealer.seal(plain) : plain;
  }

  /** In one step: both or nothing. False: it is not on disk, and nothing changed. `signIn`: closing lets it finish. */
  replace(next: Pick<Saved, 'sealed' | 'asked'>, { signIn = false } = {}): Promise<boolean> {
    return this.#write(next, false, signIn);
  }

  /** Counts in any case. False: it is still on disk. Then `finishRemoval` or any other write removes it there too. */
  remove(): Promise<boolean> {
    return this.#write({ sealed: null }, true, true);
  }

  /** Tries a removal again that the disk refused. */
  async finishRemoval(): Promise<void> {
    if (this.#owed) await this.note({});
  }

  /**
   * Counts also when the disk does not take it. A function decides in its turn, when the file was read if that is
   * possible at all. Without an answer nothing is written.
   */
  async note(patch: Notes | (() => Notes | undefined)): Promise<void> {
    await this.#write(patch, true, false);
  }

  /** When everything asked for so far is read and written, or has failed. */
  async settled(): Promise<void> {
    await Promise.all([this.#reads, this.#writes]);
  }

  /**
   * One after the other. Whether it is on disk. `counts`: from its turn on, whatever the disk says. Otherwise only once
   * it is written. `finishes`: also after `close`.
   *
   * Once a removal is owed, each turn that has the file writes it, whatever the turn was for. If the app closed during its
   * read, it writes nothing else.
   */
  #write(
    what: Partial<Saved> | (() => Partial<Saved> | undefined),
    counts: boolean,
    finishes: boolean,
  ): Promise<boolean> {
    const turn = this.#writes.then(async () => {
      const over = () => this.#closed && !finishes;
      if (over()) return false;
      await this.#load().catch(() => {});
      const late = this.#owed;
      const own = over() ? undefined : typeof what === 'function' ? what() : what;
      const change = own ?? (late && {});
      if (!change) return false;
      if (counts) this.#keep(merged(this.#saved, change));
      if (counts && change.sealed === null) this.#owed = true;
      if (!this.#read) return false;
      const next = merged(this.#saved, change);
      if (this.#file && next.sealed !== FOREIGN) await writeJson(this.#file, next);
      this.#owed = false;
      this.#keep(next);
      if (late) this.#news();
      return true;
    });
    const written = turn.catch(() => false);
    this.#writes = written;
    return written;
  }
}
