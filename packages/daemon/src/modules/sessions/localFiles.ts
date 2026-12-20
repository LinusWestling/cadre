import { constants, realpath } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { HTTP } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import { mimeOf } from '../../core/fileMime.ts';
import { nearbyFile, sensitivePath } from '../../core/linkedFiles.ts';
import { homeDir, isWithin } from '../../core/paths.ts';
import type { Router } from '../../core/router.ts';
import type { Signer } from '../../core/signing.ts';
import { linkedKind } from '../preview/index.ts';
import { mentionedChatFiles } from './chatFiles.ts';

// The native resolver also canonicalizes casing on case-insensitive filesystems.
const canonicalPath = promisify(realpath.native);
const KIND = 'session-file';
const TTL_MS = 10 * 60_000;
const SYSTEM_FILES = process.platform === 'linux' ? /^\/(?:dev|proc|sys)(?:\/|$)/ : /^\/dev(?:\/|$)/;
const FILE_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

function localPath(input: string, cwd: string, desktop: boolean): string | null {
  // Only an explicit desktop link may start with parent segments. The resolved
  // destination still needs a workspace match or an exact agent reference.
  if (desktop && input.startsWith('../')) {
    const prefix = /^(?:\.\.\/)+/.exec(input)?.[0] ?? '';
    cwd = path.resolve(cwd, prefix);
    input = input.slice(prefix.length);
    if (!input || input.startsWith('~') || path.isAbsolute(input)) return null;
  }
  const name = input.startsWith('~/') ? path.join(homeDir(), input.slice(2)) : input;
  if (
    /\p{Cc}/u.test(name) ||
    input.split(/[\\/]/).includes('..') ||
    /^[\\/]{2}/.test(name) ||
    (process.platform !== 'win32' && /^[a-z]:/i.test(name)) ||
    name.replace(/^[a-z]:[\\/]/i, '').includes(':') ||
    (process.platform === 'win32' &&
      (/^[\\/]/.test(name) || name.split(/[\\/]/).some((part) => /[. ]$/.test(part) && part !== '.')))
  )
    return null;
  return path.resolve(cwd, name);
}

// macOS exposes temporary files under both /tmp and /private/tmp (and likewise /var).
function macPath(file: string): string {
  return process.platform === 'darwin' && /^\/(?:tmp|var)(?:\/|$)/.test(file) ? `/private${file}` : file;
}

function safePath(file: string, dataDir: string): boolean {
  const fromData = path.relative(macPath(dataDir), macPath(file));
  const outsideData = fromData === '..' || fromData.startsWith(`..${path.sep}`) || path.isAbsolute(fromData);
  return !SYSTEM_FILES.test(file) && !sensitivePath(file) && outsideData;
}

/** The range a normal browser viewer requests. Ignore unsupported units or multiple ranges. */
function bytes(range: string | undefined, size: number): { start: number; end: number } | null | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range ?? '');
  if (!match) return undefined;
  const [, from, to] = match;
  if ((!from && !to) || !size) return null;
  const start = from ? Number(from) : Math.max(0, size - Number(to));
  const end = from && to ? Math.min(size - 1, Number(to)) : size - 1;
  return start <= end ? { start, end } : null;
}

export function registerSessionFiles(router: Router, ctx: DaemonContext, signer: Signer): void {
  router.register('session.fileUrl', async ({ sessionId, path: input }, caller) => {
    const session = ctx.sessions.get(sessionId) ?? fail('not_found', 'No such session');
    if (caller.role === 'device' && (!caller.deviceId || !ctx.auth.devices.has(caller.deviceId))) {
      fail('forbidden', 'Device is no longer paired');
    }

    const desktop = caller.role === 'desktop';
    const original = localPath(input, session.worktreePath, desktop);
    const dataDir = await canonicalPath(ctx.config.dataDir).catch(() => ctx.config.dataDir);
    if (!original || !safePath(original, ctx.config.dataDir) || !safePath(original, dataDir)) {
      return fail('forbidden', 'File is unavailable');
    }
    let requested = original;
    if (
      desktop &&
      !path.isAbsolute(input) &&
      !input.startsWith('~/') &&
      !(await lstat(original).catch(() => null))
    ) {
      requested = (await nearbyFile(session.worktreePath, input)) ?? original;
      if (!safePath(requested, ctx.config.dataDir) || !safePath(requested, dataDir))
        return fail('forbidden', 'File is unavailable');
    }
    const roots = [session.worktreePath, ...ctx.repos.paths()].filter((root) => isWithin(root, requested));
    // Devices need an agent reference for every file. Desktop only needs one outside a workspace.
    // User prompts, hub quotes and tool output do not grant access just by being recorded.
    const needsMention = !desktop || !roots.length;
    const mentioned =
      needsMention &&
      ctx.sessions.items(sessionId).some(
        (item) =>
          (item.kind === 'agent' || (item.kind === 'system' && item.code === 'claude-side-answer')) &&
          mentionedChatFiles(item.text, desktop).some((ref) => {
            const candidate = localPath(ref, session.worktreePath, desktop);
            return candidate !== null && macPath(candidate) === macPath(original);
          }),
      );
    if (needsMention && !mentioned) {
      return fail('forbidden', 'File is unavailable');
    }

    const file = await canonicalPath(requested).catch(() => null);
    if (!file || !safePath(file, dataDir)) return fail('not_found', 'File is unavailable');
    const contained = roots.length ? roots.some((root) => isWithin(root, file)) : macPath(requested) === file;
    if (!contained) return fail('forbidden', 'File is unavailable');

    const info = await lstat(file, { bigint: true }).catch(() => null);
    if (!info?.isFile() || (await canonicalPath(file).catch(() => null)) !== file) {
      return fail('not_found', 'File is unavailable');
    }
    const { token } = signer.sign(
      {
        k: KIND,
        file,
        sessionId,
        inode: String(info.ino),
        dev: String(info.dev),
        ...(caller.deviceId ? { device: caller.deviceId } : {}),
      },
      TTL_MS,
    );
    return {
      url: `${HTTP.sessionFiles}${encodeURIComponent(path.basename(file))}?s=${token}`,
      ...(desktop
        ? {
            desktopPath: file,
            desktopPreview: {
              kind: linkedKind(file),
              size: Number(info.size),
              mtimeMs: Number(info.mtimeMs),
            },
          }
        : {}),
    };
  });

  ctx.httpRoutes.push(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!url.pathname.startsWith(HTTP.sessionFiles)) return false;
    const deny = (status: number, message: string) => {
      res.writeHead(status, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end(message);
      return true;
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return deny(405, 'Method not allowed');
    const claim = signer.verify(url.searchParams.get('s'), KIND);
    if (!claim || (typeof claim.device === 'string' && !ctx.auth.devices.has(claim.device))) {
      return deny(403, 'Invalid or expired link');
    }

    const file = String(claim.file);
    if (
      url.pathname !== HTTP.sessionFiles + encodeURIComponent(path.basename(file)) ||
      !ctx.sessions.get(String(claim.sessionId))
    )
      return deny(404, 'File is unavailable');
    const handle = await open(file, FILE_FLAGS).catch(() => null);
    if (!handle) return deny(404, 'File is unavailable');

    try {
      const info = await handle.stat({ bigint: true });
      // Stream the verified descriptor, even if a path is replaced while a response is in flight.
      if (
        !info.isFile() ||
        String(info.ino) !== claim.inode ||
        String(info.dev) !== claim.dev ||
        (await canonicalPath(file).catch(() => null)) !== file
      )
        return deny(404, 'File is unavailable');

      const size = Number(info.size);
      const range = bytes(req.headers.range, size);
      const mime = mimeOf(file);
      const name = encodeURIComponent(path.basename(file)).replace(
        /['()*]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
      );
      const headers = {
        'content-type': mime,
        'content-disposition': `inline; filename*=UTF-8''${name}`,
        // SVG can contain scripts and links. Keep it isolated even in a top-level viewer.
        ...(mime === 'image/svg+xml'
          ? { 'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'" }
          : {}),
        'x-content-type-options': 'nosniff',
        'cross-origin-resource-policy': 'same-origin',
        'referrer-policy': 'no-referrer',
        'cache-control': 'private, no-store',
        'accept-ranges': 'bytes',
      };
      if (range === null) {
        res.writeHead(416, { ...headers, 'content-range': `bytes */${size}` }).end();
        return true;
      }
      res.writeHead(range ? 206 : 200, {
        ...headers,
        'content-length': range ? range.end - range.start + 1 : size,
        ...(range ? { 'content-range': `bytes ${range.start}-${range.end}/${size}` } : {}),
      });
      if (req.method === 'HEAD' || size === 0) res.end();
      else
        await pipeline(handle.createReadStream({ autoClose: false, ...(range ?? { end: size - 1 }) }), res);
      return true;
    } catch {
      if (!res.headersSent) return deny(404, 'File is unavailable');
      res.destroy();
      return true;
    } finally {
      await handle.close().catch(() => {});
    }
  });
}
