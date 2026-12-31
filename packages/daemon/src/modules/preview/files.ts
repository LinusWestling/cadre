import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { HTTP } from '@aieditor/shared';
import { mimeOf } from '../../core/fileMime.ts';
import { isGitInternal, resolveOutsideGit } from '../../core/paths.ts';
import type { Signer } from '../../core/signing.ts';
import type { RepoRegistry } from '../repos/index.ts';
import { inlineKinds, kindOf } from './kinds.ts';

/**
 * CSP for every served preview file. `sandbox` (no allow-* flags) gives the document an opaque
 * origin with scripts, forms and plugins off, so even if a browser navigates straight to a
 * malicious file it cannot touch the app origin's storage or /ws.
 */
export const FILE_CSP =
  "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self'";

export const FILE_URL_TTL_MS = 30 * 60_000;

/** Build the signed, path-scoped URL (relative, so it also works through a remote origin). */
export function signedFileUrl(signer: Signer, repoId: string, rel: string) {
  const { token, expiresAt } = signer.sign({ k: 'file', r: repoId, p: rel }, FILE_URL_TTL_MS);
  const name = encodeURIComponent(path.basename(rel));
  return { url: `${HTTP.files}${name}?s=${token}`, expiresAt: new Date(expiresAt).toISOString() };
}

export function createFilesRoute(signer: Signer, repos: RepoRegistry) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!url.pathname.startsWith(HTTP.files)) return false;
    const deny = (code: number, msg: string) => {
      res.writeHead(code, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end(msg);
      return true;
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return deny(405, 'method not allowed');
    const claim = signer.verify(url.searchParams.get('s'), 'file');
    if (!claim) return deny(403, 'invalid or expired link');
    const rel = String(claim.p);
    if (isGitInternal(rel)) return deny(403, 'forbidden');
    let abs: string;
    try {
      const repo = await repos.require(String(claim.r));
      abs = await resolveOutsideGit(repo.path, rel);
    } catch {
      return deny(404, 'not found');
    }
    const st = await stat(abs).catch(() => null);
    if (!st?.isFile()) return deny(404, 'not found');

    const kind = kindOf(abs);
    const base: Record<string, string | number> = {
      'content-type': mimeOf(abs),
      'content-security-policy': FILE_CSP,
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'same-origin',
      'referrer-policy': 'no-referrer',
      'cache-control': 'private, no-store',
      'accept-ranges': 'bytes',
      'content-disposition': `${inlineKinds.has(kind) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(path.basename(abs))}`,
    };
    let start = 0;
    let end = st.size - 1;
    let status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
    if (range && st.size > 0) {
      const [, a, b] = range;
      if (a === '' && b !== '') start = Math.max(0, st.size - Number(b));
      else {
        start = Number(a);
        if (b !== '') end = Math.min(end, Number(b));
      }
      if (start > end || start >= st.size) {
        res.writeHead(416, { 'content-range': `bytes */${st.size}` }).end();
        return true;
      }
      status = 206;
      base['content-range'] = `bytes ${start}-${end}/${st.size}`;
    }
    base['content-length'] = st.size === 0 ? 0 : end - start + 1;
    res.writeHead(status, base);
    if (req.method === 'HEAD' || st.size === 0) res.end();
    // Unlike `pipe`, this closes the file when the client goes away (every seek in a video), and ends the
    // response if the file cannot be read.
    else pipeline(createReadStream(abs, { start, end }), res, () => {});
    return true;
  };
}
