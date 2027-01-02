import { lstat } from 'node:fs/promises';

/** Compare the same file entry as well as its timestamps. Never offer to restore through a symlink. */
export async function fileVersion(abs: string): Promise<string | null | undefined> {
  try {
    const s = await lstat(abs, { bigint: true });
    if (!s.isFile()) return undefined;
    return [s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size].join(':');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
