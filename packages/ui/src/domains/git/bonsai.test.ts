import { describe, expect, it } from 'vitest';
import {
  BONSAI_HEIGHT,
  BONSAI_WIDTH,
  type BonsaiWeek,
  growBonsai,
  paintBonsai,
  seasonOf,
  weeksOf,
} from './bonsai.ts';

const weeks = (): BonsaiWeek[] =>
  Array.from({ length: 52 }, (_, index) => ({
    from: `2026-w${index}`,
    to: `2026-w${index}`,
    commits: index % 5 === 0 ? 0 : index + 1,
    activeDays: index % 7,
  }));

const ink = (pixels: Uint8ClampedArray) => {
  let count = 0;
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i]! > 0) count += 1;
  return count;
};

const hasColor = (pixels: Uint8ClampedArray, rgb: readonly [number, number, number]) => {
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i] === rgb[0] && pixels[i + 1] === rgb[1] && pixels[i + 2] === rgb[2] && pixels[i + 3]) {
      return true;
    }
  }
  return false;
};

describe('weeksOf', () => {
  it('builds 52 oldest-first weeks ending today and totals active days', () => {
    const days = Array.from({ length: 7 }, (_, index) => ({ date: `2025-12-${17 + index}`, commits: 1 }));
    days.push(
      { date: '2026-12-15', commits: 2 },
      { date: '2026-12-15', commits: 3 },
      { date: '2025-12-16', commits: 20 },
      { date: '2026-12-16', commits: 20 },
    );
    const result = weeksOf(days, '2026-12-15');
    expect(result).toHaveLength(52);
    expect(result[0]).toEqual({ from: '2025-12-17', to: '2025-12-23', commits: 7, activeDays: 7 });
    expect(result[51]).toEqual({ from: '2026-12-09', to: '2026-12-15', commits: 5, activeDays: 1 });
    expect(result.reduce((sum, week) => sum + week.commits, 0)).toBe(12);
  });

  it('accepts a Date without changing its local calendar day', () => {
    const result = weeksOf([], new Date(2026, 11, 15, 23, 59));
    expect(result[51]!.to).toBe('2026-12-15');
  });
});

describe('seasonOf', () => {
  it.each([
    ['2026-03-01', 'spring'],
    ['2026-06-01', 'summer'],
    ['2026-09-01', 'autumn'],
    ['2026-12-01', 'winter'],
    ['2026-02-01', 'winter'],
  ] as const)('maps %s to %s', (date, season) => expect(seasonOf(date)).toBe(season));
});

describe('growBonsai', () => {
  it('is deterministic per repository name and varies between names', () => {
    const data = weeks();
    expect(growBonsai('orchard', data)).toEqual(growBonsai('orchard', data));
    expect(growBonsai('orchard', data)).not.toEqual(growBonsai('another-repository', data));
  });

  it('creates one left-to-right pad per week, with bare twigs and full-week blooms', () => {
    const data = weeks();
    data[0] = { ...data[0]!, commits: 7, activeDays: 7 };
    const tree = growBonsai('orchard', data);
    expect(tree.pads).toHaveLength(52);
    expect(tree.pads[0]!.bloom).toBe(true);
    expect(tree.pads[5]!.commits).toBe(0);
    expect(tree.pads[5]!.rx).toBe(0);
    expect(tree.pads[9]!.rx).toBeGreaterThan(tree.pads[1]!.rx);
    // Seven or eight weeks to a bough, so neighbouring boughs may overlap; two boughs on it never does.
    for (let i = 16; i < tree.pads.length; i += 1) {
      expect(tree.pads[i]!.x).toBeGreaterThan(tree.pads[i - 16]!.x);
    }
  });

  it('spreads the weeks of a young repository over the whole crown', () => {
    const young = weeks().map((week, i) => ({ ...week, commits: i === 49 ? 8 : i === 51 ? 100 : 0 }));
    const { pads } = growBonsai('orchard', young);
    expect(pads).toHaveLength(52);
    expect([pads[0]!.week, pads[26]!.week, pads[51]!.week]).toEqual([49, 50, 51]);
    // Leaves from the first to the last bough; bare only where a week since the start had no commits.
    expect(pads.every((leaf) => leaf.commits === young[leaf.week]!.commits)).toBe(true);
    expect(pads.filter((leaf) => leaf.rx === 0).every((leaf) => leaf.week === 50)).toBe(true);
  });

  it.each(['orchard', 'a', 'very/long repository name ✳', 'bonsai-4'])(
    'keeps the whole geometry inside the grid for %s',
    (name) => {
      const tree = growBonsai(name, weeks());
      for (const point of tree.trunk) {
        expect(point.x - (point.width ?? 1)).toBeGreaterThanOrEqual(0);
        expect(point.x + (point.width ?? 1)).toBeLessThan(BONSAI_WIDTH);
        expect(point.y).toBeGreaterThanOrEqual(0);
        expect(point.y).toBeLessThan(BONSAI_HEIGHT);
      }
      for (const leaf of tree.pads) {
        expect(leaf.x - leaf.rx).toBeGreaterThanOrEqual(0);
        expect(leaf.x + leaf.rx).toBeLessThan(BONSAI_WIDTH);
        expect(leaf.y - leaf.ry).toBeGreaterThanOrEqual(0);
        expect(leaf.y + leaf.ry).toBeLessThan(BONSAI_HEIGHT);
      }
    },
  );
});

describe('paintBonsai', () => {
  it('paints RGBA pixels without a DOM and grows trunk, branches, then leaves', () => {
    const tree = growBonsai('orchard', weeks());
    const pot = paintBonsai(tree, { season: 'summer', progress: 0 });
    const trunk = paintBonsai(tree, { season: 'summer', progress: 0.2 });
    const branches = paintBonsai(tree, { season: 'summer', progress: 0.55 });
    const leaves = paintBonsai(tree, { season: 'summer', progress: 1 });
    expect(pot).toHaveLength(BONSAI_WIDTH * BONSAI_HEIGHT * 4);
    expect(ink(pot)).toBeGreaterThan(0);
    expect(ink(trunk)).toBeGreaterThan(ink(pot));
    expect(ink(branches)).toBeGreaterThan(ink(trunk));
    expect(ink(leaves)).toBeGreaterThan(ink(branches));
    expect(hasColor(leaves, [31, 73, 49])).toBe(true);
    expect(hasColor(leaves, [55, 116, 65])).toBe(true);
    expect(hasColor(leaves, [119, 169, 82])).toBe(true);
  });

  it('adds winter snow and a visible hover highlight', () => {
    const tree = growBonsai('orchard', weeks());
    const winter = paintBonsai(tree, { season: 'winter', progress: 1 });
    const hovered = paintBonsai(tree, { season: 'winter', progress: 1, hover: 1 });
    expect(hasColor(winter, [231, 238, 234])).toBe(true);
    expect(hasColor(hovered, [250, 239, 181])).toBe(true);
    expect(hovered).not.toEqual(winter);
  });
});
