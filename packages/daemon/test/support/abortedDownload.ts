import { fstatSync, statSync } from 'node:fs';
import http from 'node:http';
import { eventually } from './eventually.ts';

/**
 * Fetch `url`, drop the connection at the first chunk and wait until `file` is closed again. For a server that
 * runs in this process (its open files are ours). Not on Windows: descriptors have no inode there.
 */
export async function abortedDownload(url: string, file: string): Promise<void> {
  const { ino } = statSync(file);
  const open = () =>
    Array.from({ length: 1024 }, (_, fd) => fd).some((fd) => {
      try {
        return fstatSync(fd).ino === ino;
      } catch {
        return false;
      }
    });
  await new Promise<void>((resolve, reject) => {
    const req = http.get(url, (res) => {
      res.once('data', () => {
        req.destroy();
        resolve();
      });
    });
    req.on('error', reject);
  });
  await eventually(() => !open(), { timeoutMs: 3000, what: 'the file to be closed' });
}
