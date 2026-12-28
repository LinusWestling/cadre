import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const pendingWrites = new Map<string, Promise<void>>();
let tempCounter = 0;

/** Read a JSON file, or return `fallback` if it does not exist. */
export async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw e;
  }
}

/** Atomic write (temp file + rename), mode 0600: data dir files can hold device hashes. */
export async function writeJson(
  file: string,
  value: unknown,
  format: 'pretty' | 'compact' = 'pretty',
): Promise<void> {
  const content = `${JSON.stringify(value, null, format === 'compact' ? undefined : 2)}\n`;
  const previous = pendingWrites.get(file) ?? Promise.resolve();
  const write = previous
    .catch(() => {})
    .then(async () => {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.${tempCounter++}.tmp`;
      try {
        await writeFile(tmp, content, { mode: 0o600 });
        await rename(tmp, file);
      } catch (e) {
        await unlink(tmp).catch(() => {});
        throw e;
      }
    });
  pendingWrites.set(file, write);
  return write.finally(() => {
    if (pendingWrites.get(file) === write) pendingWrites.delete(file);
  });
}
