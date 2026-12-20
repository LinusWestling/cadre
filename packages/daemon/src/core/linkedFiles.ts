import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fail } from './errors.ts';
import { isSkippedDir, projectParents, resolveInside } from './paths.ts';

const SENSITIVE =
  /^(?:\.env.*|.*\.(?:pem|key|p12|pfx)|id_(?:rsa|dsa|ecdsa|ed25519).*|\.ssh|\.gnupg|\.git(?:-credentials)?|\.aws|\.credentials\.json|\.netrc|\.npmrc|keychains?|.*\.keychain(?:-db)?)$/i;

export const sensitivePath = (file: string): boolean =>
  file.split(/[\\/]/).some((part) => SENSITIVE.test(part));

/** The exact path was missing. Try the same relative path from nearby folders, nearest first.
 * Only walk down from the selected folder, never into its siblings or through directory symlinks. */
export async function nearbyFile(root: string, relative: string): Promise<string | null> {
  if (
    path.isAbsolute(relative) ||
    relative.split(/[\\/]/).some((s) => s === '..' || (s !== '.' && isSkippedDir(s)))
  )
    return null;
  const parents = projectParents(root);
  let level = [root];
  let budget = 1000;
  for (let depth = 1; depth <= 3; depth++) {
    const children: string[] = [];
    for (const dir of level) {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory() || isSkippedDir(entry.name)) continue;
        if (--budget < 0) return null;
        children.push(path.join(dir, entry.name));
      }
    }
    const parent = parents[depth - 1];
    const candidates = parent ? [parent, ...children] : children;
    let match: string | null = null;
    for (const dir of candidates) {
      const file = path.resolve(dir, relative);
      if (!(await stat(file).catch(() => null))?.isFile()) continue;
      if (!(await resolveInside(dir, relative).catch(() => null))) continue;
      if (match && match !== file)
        fail('bad_request', 'More than one file matches this link. Use the full path.');
      match = file;
    }
    if (match) return match;
    level = children;
  }
  return null;
}
