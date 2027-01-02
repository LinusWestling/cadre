import path from 'node:path';
import { z } from 'zod';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import type { Sealer } from '../remote/index.ts';
import { ticket, view } from './api.ts';

const FILE = 'account.json';

const secret = view.extend({ session: ticket });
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
    list: z.object({ tried: time, open: z.boolean().optional() }).nullable().catch(null),
  })
  .catch({ ...EMPTY, sealed: FOREIGN });
type Saved = z.infer<typeof record>;
type Notes = Partial<Omit<Saved, 'sealed'>>;

/** A look at the list that brought none leaves what was known before. */
const merged = <T extends Partial<Saved>>(known: T, change: Partial<Saved>): T => {
  const list = change.list && { ...change.list, open: change.list.open ?? known.list?.open };
  return { ...known, ...change, ...(list && { list }) };
};

/**
 * `<dataDir>/account.json`, and its only writer. Sealed: the session, and the address and way shown with
 * it. Not sealed: times, counts and whether the list names this app. A development build shares the installed app's data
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
  readonly #news: () => void;

  /** `news`: called each time `available` changes, whatever changed it, and when a removal is made up for. */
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
   * that is being saved and a removal still go on.
   */
  close(): void {
    this.#closed = true;
  }

  /** Only a file that is not there counts as empty. Any other failure rejects, and the next use tries again. */
  async load(): Promise<void> {
    if (this.#closed) throw new Error('The app is closing');
    await this.#load();
  }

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
    const before = this.available;
    this.#saved = saved;
    if (this.available !== before) this.#news();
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

  /** When everything asked for so far is written, or has failed. */
  async settled(): Promise<void> {
    await this.#writes;
  }

  /**
   * One after the other. Whether it is on disk. `counts`: from its turn on, whatever the disk says. Otherwise only once
   * it is written. `finishes`: also after `close`.
   */
  #write(
    what: Partial<Saved> | (() => Partial<Saved> | undefined),
    counts: boolean,
    finishes: boolean,
  ): Promise<boolean> {
    const turn = this.#writes.then(async () => {
      if (this.#closed && !finishes) throw new Error('The app is closing');
      const unread = await this.#load().then(
        () => undefined,
        (error: unknown) => ({ error }),
      );
      const late = this.#owed;
      // The app can have closed during that read. Then only a removal that is still owed is written, and nothing else.
      const closed = this.#closed && !finishes;
      if (closed && !late) throw new Error('The app is closing');
      const change = closed ? {} : typeof what === 'function' ? what() : what;
      if (!change) return;
      if (counts) this.#keep(merged(this.#saved, change));
      if (counts && change.sealed === null) this.#owed = true;
      if (unread) throw unread.error;
      const next = merged(this.#saved, change);
      if (this.#file && next.sealed !== FOREIGN) await writeJson(this.#file, next);
      this.#owed = false;
      this.#keep(next);
      if (late) this.#news();
    });
    const written = turn.then(
      () => true,
      () => false,
    );
    this.#writes = written;
    return written;
  }
}
