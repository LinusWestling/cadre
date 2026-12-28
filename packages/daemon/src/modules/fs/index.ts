import { lstat, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FileContent, FileEntry } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import { resolveInside } from '../../core/paths.ts';
import type { Router } from '../../core/router.ts';

const MAX_TEXT = 10_000_000;
const MAX_BINARY = 2_000_000;

/** Segments the editor must never touch: git internals. */
const isGitInternal = (rel: string): boolean => rel.split(/[\\/]/).includes('.git');

const looksBinary = (b: Buffer): boolean => b.subarray(0, 8000).includes(0);

async function readContent(abs: string, rel: string): Promise<FileContent> {
  const st = await stat(abs).catch((e: NodeJS.ErrnoException) =>
    e.code === 'ENOENT' ? fail('not_found', `${rel} does not exist`) : Promise.reject(e),
  );
  if (!st.isFile()) fail('bad_request', `${rel} is not a file`);
  if (st.size > MAX_TEXT) {
    return { path: rel, content: '', encoding: 'utf8', binary: true, size: st.size, mtimeMs: st.mtimeMs };
  }
  const buf = await readFile(abs);
  if (looksBinary(buf)) {
    const small = buf.length <= MAX_BINARY;
    return {
      path: rel,
      content: small ? buf.toString('base64') : '',
      encoding: 'base64',
      binary: true,
      size: buf.length,
      mtimeMs: st.mtimeMs,
    };
  }
  return {
    path: rel,
    content: buf.toString('utf8'),
    encoding: 'utf8',
    binary: false,
    size: buf.length,
    mtimeMs: st.mtimeMs,
  };
}

/**
 * Files for the light editor and file browsing. All paths go through core/paths.ts resolveInside().
 * `fs.list` / `fs.read` are available to paired phones read-only; `fs.write` is desktop only (D6).
 */
export function registerFs(router: Router, ctx: DaemonContext): void {
  router.register('fs.list', async ({ repoId, dir }) => {
    const repo = await ctx.repos.requireLocation(repoId);
    const rel = dir === '' || dir === '.' ? '.' : dir;
    if (isGitInternal(rel)) fail('forbidden', '.git is not browsable');
    const abs = await resolveInside(repo.path, rel);
    let names: import('node:fs').Dirent[];
    try {
      names = await readdir(abs, { withFileTypes: true });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return fail('not_found', 'folder does not exist');
      if (code === 'ENOTDIR') return fail('bad_request', 'not a folder');
      throw e;
    }
    const entries: FileEntry[] = [];
    for (const d of names) {
      if (d.name === '.git') continue;
      const p = rel === '.' ? d.name : path.posix.join(rel, d.name);
      if (d.isSymbolicLink()) {
        entries.push({ name: d.name, path: p, type: 'symlink' });
      } else if (d.isDirectory()) {
        entries.push({ name: d.name, path: p, type: 'dir' });
      } else {
        const size = (await lstat(path.join(abs, d.name)).catch(() => null))?.size;
        entries.push(
          size === undefined
            ? { name: d.name, path: p, type: 'file' }
            : { name: d.name, path: p, type: 'file', size },
        );
      }
    }
    return entries.sort(
      (a, b) => Number(b.type === 'dir') - Number(a.type === 'dir') || a.name.localeCompare(b.name),
    );
  });

  router.register('fs.read', async ({ repoId, path: rel }) => {
    const repo = await ctx.repos.requireLocation(repoId);
    if (isGitInternal(rel)) fail('forbidden', '.git is not readable');
    return readContent(await resolveInside(repo.path, rel), rel);
  });

  router.register('fs.write', async ({ repoId, path: rel, content, expectedMtimeMs }) => {
    const repo = await ctx.repos.requireLocation(repoId);
    if (isGitInternal(rel)) fail('forbidden', '.git is not writable');
    const abs = await resolveInside(repo.path, rel);
    const st = await stat(abs).catch(() => null);
    if (st && !st.isFile()) fail('bad_request', `${rel} is not a file`);
    if (st && expectedMtimeMs !== undefined && Math.abs(st.mtimeMs - expectedMtimeMs) > 1) {
      fail('conflict', `${rel} changed on disk since it was opened`, { mtimeMs: st.mtimeMs });
    }
    if (!st && expectedMtimeMs !== undefined) fail('conflict', `${rel} was deleted since it was opened`);
    await writeFile(abs, content, 'utf8');
    return readContent(abs, rel);
  });
}
