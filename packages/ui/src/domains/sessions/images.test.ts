import { describe, expect, it } from 'vitest';
import { MAX_IMAGE_BYTES, pickImages } from './images.ts';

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
