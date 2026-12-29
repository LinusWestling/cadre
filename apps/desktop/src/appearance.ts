import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const MAX_BYTES = 4 * 1024;

export interface AppearanceStore {
  readAppearance(): string | null;
  saveAppearance(json: unknown): Promise<void>;
}

function isAppearanceJson(json: unknown): json is string {
  if (typeof json !== 'string' || json.length > MAX_BYTES || Buffer.byteLength(json) > MAX_BYTES)
    return false;
  try {
    const value: unknown = JSON.parse(json);
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  } catch {
    return false;
  }
}

async function loadAppearance(file: string): Promise<string | null> {
  try {
    if (!(await stat(file)).isFile()) return null;
    // The end offset is inclusive, so read one extra byte to detect an oversized file.
    const chunks: Buffer[] = [];
    for await (const chunk of createReadStream(file, { end: MAX_BYTES })) chunks.push(chunk);
    const json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
    return isAppearanceJson(json) ? json : null;
  } catch {
    return null;
  }
}

/** One store per main process, initialized before the first renderer loads. */
export async function createAppearanceStore(userData: string): Promise<AppearanceStore> {
  const file = path.join(userData, 'appearance.json');
  let current = await loadAppearance(file);
  let pending = Promise.resolve();

  return {
    readAppearance: () => current,
    async saveAppearance(json) {
      if (!isAppearanceJson(json)) throw new Error('Appearance must be a JSON object of at most 4 KiB');

      const write = pending.then(async () => {
        await mkdir(userData, { recursive: true, mode: 0o700 });
        const temp = `${file}.${randomUUID()}.tmp`;
        try {
          await writeFile(temp, json, { mode: 0o600, flag: 'wx', flush: true });
          await rename(temp, file);
        } catch (error) {
          await unlink(temp).catch(() => {});
          throw error;
        }
        current = json;
      });
      pending = write.catch(() => {});
      await write;
    },
  };
}
