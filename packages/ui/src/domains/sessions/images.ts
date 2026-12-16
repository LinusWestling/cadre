import type { PromptImage } from './logic.ts';

/** Reading the images a user attaches to a message (desktop and phone composers). */

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export const MAX_IMAGES = 5;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/**
 * What the images of one message may add up to, as base64. Text and images travel in one WebSocket message and
 * the daemon takes 4 MiB (`MAX_FRAME` in server/ws.ts); the rest is for a text of any allowed length.
 */
export const MAX_IMAGES_CHARS = 3_000_000;
/** A larger picture is made smaller first, so that five of them always fit. */
export const KEEP_BYTES = 430 * 1024;

/** Which of these files can go with a message that already has `have` images, and why others cannot. */
export function pickImages<F extends { type: string; size: number }>(
  files: readonly F[],
  have: number,
): { take: F[]; error: string } {
  const images = files.filter((f) => IMAGE_TYPES.includes(f.type));
  const fit = images.filter((f) => f.size <= MAX_IMAGE_BYTES);
  const take = fit.slice(0, Math.max(0, MAX_IMAGES - have));
  const error =
    images.length < files.length
      ? 'Only PNG, JPEG, GIF and WebP images can be attached'
      : fit.length < images.length
        ? 'Images must be under 10 MB'
        : take.length < fit.length
          ? `At most ${MAX_IMAGES} images per message`
          : '';
  return { take, error };
}

/** Adds images that were read to the ones a message has by now; `error` says why some were left out. */
export function fitImages(
  have: readonly PromptImage[],
  more: readonly PromptImage[],
): { images: PromptImage[]; error: string } {
  const images = [...have];
  let chars = have.reduce((n, im) => n + im.data.length, 0);
  let error = '';
  for (const im of more) {
    if (images.length >= MAX_IMAGES) error = `At most ${MAX_IMAGES} images per message`;
    else if (chars + im.data.length > MAX_IMAGES_CHARS)
      error ||= 'These images are too large for one message';
    else {
      images.push(im);
      chars += im.data.length;
    }
  }
  return { images, error };
}

/** The image as it is sent: as picked when it is small, else redrawn smaller (agents scale it down anyway). */
export async function readImage(f: File): Promise<PromptImage> {
  // Redrawing a GIF would keep its first frame only.
  return readFile(f.size > KEEP_BYTES && f.type !== 'image/gif' ? await shrink(f) : f);
}

async function shrink(f: File): Promise<Blob> {
  const bitmap = await createImageBitmap(f);
  try {
    let out: Blob = f;
    for (const [side, quality] of [
      [1568, 0.85],
      [1568, 0.7],
      [1200, 0.7],
      [900, 0.6],
    ] as const) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const g = canvas.getContext('2d');
      if (!g) return f;
      // JPEG has no transparency.
      g.fillStyle = '#fff';
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      out = await new Promise<Blob>((resolve) =>
        canvas.toBlob((b) => resolve(b ?? f), 'image/jpeg', quality),
      );
      if (out.size <= KEEP_BYTES) break;
    }
    return out;
  } finally {
    bitmap.close();
  }
}

function readFile(f: Blob): Promise<PromptImage> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(r.error);
    r.onload = () =>
      resolve({ mimeType: f.type as PromptImage['mimeType'], data: String(r.result).split(',')[1] ?? '' });
    r.readAsDataURL(f);
  });
}
