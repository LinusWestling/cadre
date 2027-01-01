import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_DESKTOP_THEME, parseThemePref, type ThemePref } from '@aieditor/shared';

const MAX_BYTES = 4 * 1024;

export interface AppearanceStore {
  defaultTheme: ThemePref;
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

/** Retain the first startup choice across launches, including one made before the daemon writes its log. */
async function defaultThemeFor(userData: string): Promise<ThemePref> {
  const marker = path.join(userData, 'appearance-default-theme');
  const saved = await readFile(marker, 'utf8').catch(() => null);
  if (saved === 'system' || saved === DEFAULT_DESKTOP_THEME) return saved;
  // The single-instance lock can create userData on a fresh install. Only data written by an earlier
  // daemon is evidence of an upgrade.
  const legacy = (
    await Promise.all(
      [
        'settings.json',
        'repos.json',
        'logs/daemon.log',
        'logs/daemon.log.1',
        'sessions',
        'worktrees.json',
        'agent-keys.json',
        'devices.json',
      ].map((name) =>
        stat(path.join(userData, name)).then(
          () => true,
          (error: NodeJS.ErrnoException) => error.code !== 'ENOENT',
        ),
      ),
    )
  ).some(Boolean);
  const preference = legacy ? 'system' : DEFAULT_DESKTOP_THEME;
  try {
    await mkdir(userData, { recursive: true, mode: 0o700 });
    await writeFile(marker, preference, { mode: 0o600, flush: true });
  } catch {
    // Appearance must still load on a read-only profile.
  }
  return preference;
}

/** One store per main process, initialized before the first renderer loads. */
export async function createAppearanceStore(
  userData: string,
  applyTheme?: (theme: ThemePref) => void,
): Promise<AppearanceStore> {
  const file = path.join(userData, 'appearance.json');
  const defaultTheme = await defaultThemeFor(userData);
  let current = await loadAppearance(file);
  const updateTheme = () =>
    applyTheme?.(current === null ? defaultTheme : parseThemePref(JSON.parse(current).theme, 'system'));
  updateTheme();
  let pending = Promise.resolve();

  return {
    defaultTheme,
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
        updateTheme();
      });
      pending = write.catch(() => {});
      await write;
    },
  };
}
