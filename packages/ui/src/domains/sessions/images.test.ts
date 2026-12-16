import { describe, expect, it } from 'vitest';
import {
  fitImages,
  KEEP_BYTES,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  MAX_IMAGES_CHARS,
  pickImages,
} from './images.ts';

const f = (type = 'image/png', size = 10) => ({ type, size });

describe('pickImages', () => {
  it('takes images and says nothing', () => {
    expect(pickImages([f(), f('image/jpeg')], 0)).toEqual({ take: [f(), f('image/jpeg')], error: '' });
  });

  it('says why a file was left out', () => {
    expect(pickImages([f('application/pdf'), f()], 0)).toMatchObject({
      take: [f()],
      error: expect.stringContaining('Only PNG'),
    });
    expect(pickImages([f('image/png', MAX_IMAGE_BYTES + 1)], 0)).toMatchObject({
      take: [],
      error: 'Images must be under 10 MB',
    });
  });

  it('counts the images the message already has', () => {
    const r = pickImages([f(), f()], 4);
    expect(r.take).toHaveLength(1);
    expect(r.error).toBe('At most 5 images per message');
    expect(pickImages([f()], 5).take).toEqual([]);
  });
});

describe('fitImages', () => {
  const im = (chars: number) => ({ mimeType: 'image/png' as const, data: 'x'.repeat(chars) });

  it('keeps the images of a message within what one WebSocket message can carry', () => {
    const big = im(MAX_IMAGES_CHARS - 10);
    expect(fitImages([big], [im(10)])).toEqual({ images: [big, im(10)], error: '' });
    const r = fitImages([big], [im(11), im(5)]);
    expect(r.images).toEqual([big, im(5)]);
    expect(r.error).toBe('These images are too large for one message');
  });

  it('always has room for the most images of the size they are brought down to', () => {
    expect(MAX_IMAGES * Math.ceil(KEEP_BYTES / 3) * 4).toBeLessThanOrEqual(MAX_IMAGES_CHARS);
  });
});
