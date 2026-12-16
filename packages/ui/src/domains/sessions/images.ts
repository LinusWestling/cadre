import type { PromptImage } from './logic.ts';

/** Reading the images a user attaches to a message (desktop and phone composers). */

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export const MAX_IMAGES = 5;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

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

export function readImage(f: File): Promise<PromptImage> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(r.error);
    r.onload = () =>
      resolve({ mimeType: f.type as PromptImage['mimeType'], data: String(r.result).split(',')[1] ?? '' });
    r.readAsDataURL(f);
  });
}
