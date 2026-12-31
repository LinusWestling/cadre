import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { type ChatImage, HTTP } from '@aieditor/shared';
import type { Signer } from '../../core/signing.ts';
import type { PromptImage } from '../agents/backend.ts';

const EXT: Record<ChatImage['mimeType'], string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};
const MIME = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m])) as Record<string, string>;
const ID = /^[\w-]+\.(png|jpe?g|gif|webp)$/;
const URL_TTL_MS = 30 * 60_000;

/** `<dataDir>/session-images/<sessionId>/`: images attached to messages, kept as long as the session. */
export const imagesDir = (dataDir: string, sessionId: string): string =>
  path.join(dataDir, 'session-images', sessionId);

/** Write attached images to disk (never into the transcript). Returns the chat refs and the files' paths. */
export async function saveImages(
  dataDir: string,
  sessionId: string,
  images: { mimeType: ChatImage['mimeType']; data: string }[],
): Promise<{ refs: ChatImage[]; files: PromptImage[] }> {
  const dir = imagesDir(dataDir, sessionId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const refs: ChatImage[] = [];
  const files: PromptImage[] = [];
  for (const [i, im] of images.entries()) {
    const ext = EXT[im.mimeType];
    const id = `${randomUUID()}.${ext}`;
    const file = path.join(dir, id);
    await writeFile(file, Buffer.from(im.data, 'base64'), { mode: 0o600 });
    refs.push({ id, mimeType: im.mimeType, name: `image-${stamp}-${i + 1}.${ext}` });
    files.push({ mimeType: im.mimeType, data: im.data, path: file });
  }
  return { refs, files };
}

/** The files of images saved earlier (a message's `images` refs), to send them again. */
export function loadImages(dataDir: string, sessionId: string, refs: ChatImage[]): Promise<PromptImage[]> {
  return Promise.all(
    refs.map(async (r) => {
      if (!ID.test(r.id)) throw new Error('bad image id');
      const file = path.join(imagesDir(dataDir, sessionId), r.id);
      return { mimeType: r.mimeType, data: (await readFile(file)).toString('base64'), path: file };
    }),
  );
}

export const removeImages = (dataDir: string, sessionId: string): Promise<void> =>
  rm(imagesDir(dataDir, sessionId), { recursive: true, force: true });

export function signedImageUrl(signer: Signer, sessionId: string, imageId: string): { url: string } {
  if (!ID.test(imageId)) throw new Error('bad image id');
  const { token } = signer.sign({ k: 'simg', s: sessionId, i: imageId }, URL_TTL_MS);
  return { url: `${HTTP.sessionImages}${imageId}?s=${token}` };
}

/** The image a signed link names, or the status to refuse with. The link names the session: no path is trusted. */
export async function signedImage(
  signer: Signer,
  dataDir: string,
  url: URL,
): Promise<{ file: string; size: number; mimeType: string } | number> {
  const claim = signer.verify(url.searchParams.get('s'), 'simg');
  if (!claim) return 403;
  const id = String(claim.i);
  if (!ID.test(id)) return 403;
  const file = path.join(imagesDir(dataDir, String(claim.s)), id);
  const st = await stat(file).catch(() => null);
  if (!st?.isFile()) return 404;
  const mimeType = MIME[path.extname(id).slice(1).replace('jpeg', 'jpg')] ?? 'application/octet-stream';
  return { file, size: st.size, mimeType };
}

/** GET /api/session-images/<id>?s=<token> */
export function createImagesRoute(signer: Signer, dataDir: string) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!url.pathname.startsWith(HTTP.sessionImages)) return false;
    const deny = (code: number) => {
      res.writeHead(code, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end('not available');
      return true;
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return deny(405);
    const image = await signedImage(signer, dataDir, url);
    if (typeof image === 'number') return deny(image);
    res.writeHead(200, {
      'content-type': image.mimeType,
      'content-length': image.size,
      'content-security-policy': "sandbox; default-src 'none'",
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'same-origin',
      'cache-control': 'private, max-age=86400, immutable',
    });
    if (req.method === 'HEAD') res.end();
    else createReadStream(image.file).pipe(res);
    return true;
  };
}
