import { describe, expect, it } from 'vitest';
import { ORB_DOTS, type OrbShape, orbBetween, orbFrame, orbMoves } from './orb.ts';

const SHAPES: OrbShape[] = ['think', 'tool', 'write', 'wait', 'done', 'failed', 'rest'];

describe('orbFrame', () => {
  it.each(SHAPES)('%s keeps every dot visible and inside the picture at any time', (shape) => {
    for (let t = 0; t < 20; t += 0.37) {
      const dots = orbFrame(shape, t);
      expect(dots).toHaveLength(ORB_DOTS);
      for (const d of dots) {
        expect(Math.abs(d.x) + d.r).toBeLessThanOrEqual(1.05);
        expect(Math.abs(d.y) + d.r).toBeLessThanOrEqual(1.05);
        expect(d.r).toBeGreaterThan(0);
        expect(d.a).toBeGreaterThan(0);
        expect(d.a).toBeLessThanOrEqual(1);
      }
    }
  });

  it.each(SHAPES)('%s changes over time only when it stands for work', (shape) => {
    const same = JSON.stringify(orbFrame(shape, 0)) === JSON.stringify(orbFrame(shape, 1.3));
    expect(same).toBe(!orbMoves(shape));
  });
});

describe('orbBetween', () => {
  it('starts at the old shape, ends at the new one and clamps outside', () => {
    const a = orbFrame('wait', 0);
    const b = orbFrame('done', 0);
    expect(orbBetween(a, b, -1)).toEqual(a);
    const end = orbBetween(a, b, 2);
    end.forEach((d, i) => {
      expect(d.x).toBeCloseTo(b[i]?.x ?? Number.NaN);
      expect(d.y).toBeCloseTo(b[i]?.y ?? Number.NaN);
    });
  });
});
