import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Does Codex still have a transcript of this conversation? `codex delete` fails the same way for "gone" and "could not". */
export async function codexHasSession(
  id: string,
  root = process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
): Promise<boolean> {
  for (const dir of ['sessions', 'archived_sessions']) {
    try {
      const files = await readdir(path.join(root, dir), { recursive: true });
      if (files.some((f) => path.basename(f).includes(id))) return true;
    } catch (e) {
      // No such folder: nothing there. Unreadable: assume the worst.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return true;
    }
  }
  return false;
}
