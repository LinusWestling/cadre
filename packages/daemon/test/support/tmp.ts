import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

const dirs: string[] = [];

/**
 * Remove every directory `tempDir` handed out in this test file. Runs on its own after the file's tests.
 * Retries: a store's last atomic write can land while the folder is being emptied (ENOTEMPTY on CI).
 */
export async function cleanupTemp(): Promise<void> {
  await Promise.all(
    dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })),
  );
}
// Registered when a test file first imports this module (vitest isolates modules per file),
// so it runs after the file's own afterAll hooks have stopped whatever wrote into the dirs.
afterAll(cleanupTemp);

/** A fresh temp directory, registered for removal the moment it exists. */
export async function tempDir(prefix = 'aieditor-data-'): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
