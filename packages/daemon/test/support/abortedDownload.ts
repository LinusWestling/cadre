import { fstatSync, readdirSync, statSync } from 'node:fs';
import http from 'node:http';
import { eventually } from './eventually.ts';

/**
 * Fetch `url`, drop the connection at the first chunk and wait until `file` is closed again. For a server that
 * runs in this process (its open files are ours). Not on Windows: descriptors have no inode there.
 */
export async function abortedDownload(url: string, file: string): Promise<void> {
  const { ino } = statSync(file);
  const open = () =>
    readdirSync('/dev/fd').some((name) => {
      const fd = Number(name);
      try {
        return fstatSync(fd).ino === ino;
      } catch {
        return false;
      }
    });
  const seen = await new Promise<boolean>((resolve, reject) => {
    const req = http.get(url, (res) => {
      res.once('data', () => {
        const wasOpen = open();
        req.destroy();
        resolve(wasOpen);
      });
    });
    req.on('error', reject);
  });
  if (!seen) throw new Error('the server never had the file open: this download proves nothing');
  await eventually(() => !open(), { timeoutMs: 3000, what: 'the file to be closed' });
}
