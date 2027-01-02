import { isUtf8 } from 'node:buffer';
import { lstat, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FileContent, FileEntry } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import { fileVersion } from '../../core/fileVersion.ts';
import { isGitInternal, resolveOutsideGit } from '../../core/paths.ts';
import type { Router } from '../../core/router.ts';

const MAX_TEXT = 10_000_000;
const MAX_BINARY = 2_000_000;

const looksBinary = (b: Buffer): boolean => b.includes(0) || !isUtf8(b);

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
    const abs = await resolveOutsideGit(repo.path, rel);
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
      if (isGitInternal(d.name)) continue;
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
    return readContent(await resolveOutsideGit(repo.path, rel), rel);
  });

  // Resolve aliases before queuing. A new file has no realpath yet.
  const writeTarget = (abs: string) =>
    realpath(abs).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return path.join(await realpath(path.dirname(abs)), path.basename(abs));
    });
  // Two overlapping editor saves must not both pass the same version check.
  const writes = new Map<string, Promise<FileContent>>();
  router.register('fs.write', async ({ repoId, path: rel, content, expectedMtimeMs, expectedVersion }) => {
    const repo = await ctx.repos.requireLocation(repoId);
    if (isGitInternal(rel)) fail('forbidden', '.git is not writable');
    const abs = await resolveOutsideGit(repo.path, rel);
    const key = await writeTarget(abs);
    const write = async () => {
      if (expectedVersion !== undefined && expectedMtimeMs !== undefined)
        fail('bad_request', 'Specify only one file version check.');
      if ((await writeTarget(await resolveOutsideGit(repo.path, rel))) !== key)
        fail('conflict', `${rel} changed while waiting to save`);
      if (expectedVersion === null) {
        try {
          await writeFile(abs, content, { encoding: 'utf8', flag: 'wx' });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') fail('conflict', `${rel} already exists`);
          throw error;
        }
        return readContent(abs, rel);
      }
      const st = await stat(abs).catch((e: NodeJS.ErrnoException) =>
        e.code === 'ENOENT' ? null : Promise.reject(e),
      );
      if (st && !st.isFile()) fail('bad_request', `${rel} is not a file`);
      if (st && expectedMtimeMs !== undefined && st.mtimeMs !== expectedMtimeMs) {
        fail('conflict', `${rel} changed on disk since it was opened`, { mtimeMs: st.mtimeMs });
      }
      if (!st && expectedMtimeMs !== undefined) fail('conflict', `${rel} was deleted since it was opened`);
      if (expectedVersion !== undefined && (await fileVersion(abs)) !== expectedVersion)
        fail('conflict', `${rel} changed since the discard. Your newer changes were kept.`);
      await writeFile(abs, content, 'utf8');
      return readContent(abs, rel);
    };
    const next = Promise.resolve(writes.get(key)).then(write, write);
    writes.set(key, next);
    try {
      return await next;
    } finally {
      if (writes.get(key) === next) writes.delete(key);
    }
  });
}
