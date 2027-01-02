import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { APP_NAME, APP_SLUG } from '@aieditor/shared';
import { z } from 'zod';

/** Each part with its length before it, so that no two lists of parts give the same bytes. */
function frame(...parts: (string | Uint8Array)[]): Buffer {
  return Buffer.concat(
    parts.flatMap((part) => {
      const bytes = Buffer.from(part as Uint8Array);
      const size = Buffer.alloc(4);
      size.writeUInt32BE(bytes.length);
      return [size, bytes];
    }),
  );
}
const digest = (...parts: (string | Uint8Array)[]) => createHash('sha256').update(frame(...parts));

/** This computer's Connect account as the account service names it. It can't be turned back into the account. */
export const roomOf = (object: string): string =>
  digest(`${APP_SLUG}-connect/room/v1`, object).digest('base64url');
/** A device, by the value that its app made for itself. Under another account the same device has another name. */
export const deviceOf = (user: string, value: string): string =>
  digest('device/v1', user, Buffer.from(value, 'base64url')).digest('base64url');
/** Stands for the value of a phone that has not told its own. */
export const standIn = (peer: string): string => digest('device/peer/v1', peer).digest('base64url');
/** Tells the website which account this computer has, so that nobody pays with another one by mistake. */
export const markOf = (user: string): string => digest('mark/v1', user).digest('base64url').slice(0, 8);

const record = z.object({ v: z.literal(1), value: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
const fresh = () => randomBytes(32).toString('base64url');

/**
 * The value of this computer, made once. Cadre and Cadre Beta count as one device, so it lies beside their data folders and
 * both use the same. Whoever comes first makes it. `null`: a development build, which keeps it in memory and never touches
 * that file.
 */
export class Installation {
  readonly #file: string | null;
  #value: Promise<string> | undefined;

  constructor(dataDir: string | null) {
    this.#file = dataDir && path.join(path.dirname(dataDir), `${APP_NAME} Device`, 'device.json');
  }

  value(): Promise<string> {
    this.#value ??= this.#make();
    // A disk that refuses now may not do so the next time.
    this.#value.catch(() => {
      this.#value = undefined;
    });
    return this.#value;
  }

  async #make(): Promise<string> {
    const file = this.#file;
    if (!file) return fresh();
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    for (let tries = 0; ; tries++) {
      try {
        const value = fresh();
        // Fails if it is there, so two apps that start together never have one each.
        await writeFile(file, `${JSON.stringify({ v: 1, value })}\n`, { flag: 'wx', mode: 0o600 });
        return value;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      const text = await readFile(file, 'utf8');
      try {
        return record.parse(JSON.parse(text)).value;
      } catch (error) {
        if (tries > 4) throw error;
        // The other app is writing it just now. If it stays like this it is damaged, and a new one takes its place.
        if (tries < 4) await new Promise((resolve) => setTimeout(resolve, 50));
        else await unlink(file).catch(() => {});
      }
    }
  }
}
