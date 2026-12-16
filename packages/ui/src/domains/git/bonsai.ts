export const BONSAI_WIDTH = 128;
export const BONSAI_HEIGHT = 112;

export interface ActivityDay {
  date: string;
  commits: number;
}

export interface BonsaiWeek {
  from: string;
  to: string;
  commits: number;
  activeDays: number;
}

export type Season = 'spring' | 'summer' | 'autumn' | 'winter';

export interface BonsaiPoint {
  x: number;
  y: number;
  width?: number;
}

export interface BonsaiPad {
  x: number;
  y: number;
  rx: number;
  ry: number;
  /** Which of the weeks this leaf stands for. */
  week: number;
  commits: number;
  bloom: boolean;
}

export interface BonsaiGeometry {
  width: 128;
  height: 112;
  trunk: BonsaiPoint[];
  branches: { points: BonsaiPoint[]; width: number }[];
  pads: BonsaiPad[];
}

const DAY = 86_400_000;
const clamp = (n: number, min = 0, max = 1) => Math.max(min, Math.min(max, n));
const pad = (n: number) => String(n).padStart(2, '0');
const stamp = (date: Date) =>
  `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
const shift = (date: string, days: number) => stamp(new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY));
const validDate = (date: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`));

export function weeksOf(days: readonly ActivityDay[], today: Date | string): BonsaiWeek[] {
  const end =
    typeof today === 'string'
      ? today.slice(0, 10)
      : `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  const start = shift(end, -363);
  const totals = new Map<string, number>();
  for (const day of days) {
    if (validDate(day.date) && day.date >= start && day.date <= end) {
      totals.set(day.date, (totals.get(day.date) ?? 0) + day.commits);
    }
  }
  return Array.from({ length: 52 }, (_, index) => {
    const from = shift(start, index * 7);
    const to = shift(from, 6);
    let commits = 0;
    let activeDays = 0;
    for (let date = from; date <= to; date = shift(date, 1)) {
      const count = totals.get(date) ?? 0;
      if (count > 0) activeDays += 1;
      commits += count;
    }
    return { from, to, commits, activeDays };
  });
}

export function seasonOf(date: Date | string): Season {
  const month = typeof date === 'string' ? Number(date.slice(5, 7)) : date.getMonth() + 1;
  if (month >= 3 && month <= 5) return 'spring';
  if (month >= 6 && month <= 8) return 'summer';
  if (month >= 9 && month <= 11) return 'autumn';
  return 'winter';
}

function randomFor(name: string): () => number {
  let seed = 2166136261;
  for (let i = 0; i < name.length; i += 1) {
    seed = Math.imul(seed ^ name.charCodeAt(i), 16777619);
  }
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let n = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n;
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

/** The seven boughs of a formal tree, left to right: where each cloud of leaves sits and how wide it is. */
const BOUGHS = [
  { x: -43, y: 60, wide: 13 },
  { x: -27, y: 43, wide: 13 },
  { x: -13, y: 28, wide: 11 },
  { x: 3, y: 18, wide: 11 },
  { x: 17, y: 32, wide: 11 },
  { x: 30, y: 49, wide: 12 },
  { x: 43, y: 65, wide: 11 },
] as const;
const SOIL = 94;
const TRUNK_TOP = 24;

/**
 * The tree of one repository: the name decides its shape (bend, lean, which side hangs lower), the weeks its
 * leaves. Weeks run left to right, seven or eight to a bough. A repository younger than that has its weeks spread
 * over the whole crown: twigs are bare for weeks without work, not for weeks before there was anything.
 */
export function growBonsai(name: string, weeks: readonly BonsaiWeek[]): BonsaiGeometry {
  const random = randomFor(name);
  const jitter = (n: number) => Math.round((random() * 2 - 1) * n);
  const side = random() < 0.5 ? -1 : 1;
  const bend = side * (6 + random() * 4);
  const lean = side * random() * 4;
  const trunkX = (y: number) => {
    const t = (SOIL - y) / (SOIL - TRUNK_TOP);
    return Math.round(64 + bend * Math.sin(t * Math.PI * 1.7) * (1 - t * 0.35) + lean * t);
  };
  const trunk: BonsaiPoint[] = [];
  for (let y = SOIL; y >= TRUNK_TOP; y -= 2) {
    const t = (SOIL - y) / (SOIL - TRUNK_TOP);
    // Wide at the foot, then an even taper.
    trunk.push({ x: trunkX(y), y, width: Math.round(2 + 7 * (1 - t) ** 1.2 + 4 * Math.max(0, 1 - t * 8)) });
  }

  const boughs = (side < 0 ? BOUGHS : BOUGHS.map((b) => ({ ...b, x: -b.x })).reverse()).map((b) => ({
    x: clamp(64 + b.x + jitter(2), 23, 105),
    y: b.y + jitter(3),
    wide: b.wide,
  }));
  const limbs: BonsaiGeometry['branches'] = [];
  for (const b of boughs) {
    const foot = b.y + 5;
    const y = clamp(foot + 9 + Math.round(Math.abs(b.x - 64) / 8), TRUNK_TOP + 4, 80);
    const from = { x: trunkX(y), y, width: 3 };
    limbs.push({
      points: [
        from,
        { x: Math.round(from.x + (b.x - from.x) * 0.45), y: Math.round(foot + (y - foot) * 0.35), width: 2 },
        { x: b.x, y: foot, width: 2 },
      ],
      width: 3,
    });
  }

  const twigs: BonsaiGeometry['branches'] = [];
  const born = Math.max(
    0,
    weeks.findIndex((week) => week.commits > 0),
  );
  const pads: BonsaiPad[] = weeks.map((_, index) => {
    const of = born + Math.floor((index * (weeks.length - born)) / weeks.length);
    const week = weeks[of]!;
    const at = Math.min(boughs.length - 1, Math.floor((index * boughs.length) / Math.max(1, weeks.length)));
    const b = boughs[at]!;
    const first = Math.ceil((at * weeks.length) / boughs.length);
    const count = Math.ceil(((at + 1) * weeks.length) / boughs.length) - first;
    const across = count > 1 ? ((index - first) / (count - 1)) * 2 - 1 : 0;
    const x = clamp(Math.round(b.x + across * b.wide) + jitter(1), 10, 117);
    // A flat underside and a domed top: every other week sits higher.
    const high = (index - first) % 2 === 1 ? 5 : 0;
    const y = Math.round(b.y - high * (1 - across * across * 0.6) + across * across * 2) + jitter(1);
    const mass = week.commits > 0 ? Math.log2(week.commits + 1) : 0;
    twigs.push({
      points: [
        { x: Math.round(b.x + (x - b.x) * 0.4), y: b.y + 4 },
        // Bare: it sticks out of the leaves next to it.
        { x, y: week.commits > 0 ? y : y - 3 },
      ],
      width: 1,
    });
    return {
      x,
      y,
      rx: week.commits > 0 ? 3 + Math.min(4, Math.floor(mass * 0.8)) : 0,
      ry: week.commits > 0 ? 2 + Math.min(2, Math.floor(mass / 2.2)) : 0,
      week: of,
      commits: week.commits,
      bloom: week.activeDays === 7,
    };
  });
  return { width: BONSAI_WIDTH, height: BONSAI_HEIGHT, trunk, branches: [...limbs, ...twigs], pads };
}

type Rgb = readonly [number, number, number];
interface Palette {
  dark: Rgb;
  mid: Rgb;
  light: Rgb;
  blossom: Rgb;
}

const PALETTES: Record<Season, Palette> = {
  spring: { dark: [42, 83, 55], mid: [76, 137, 76], light: [145, 194, 105], blossom: [250, 183, 198] },
  summer: { dark: [31, 73, 49], mid: [55, 116, 65], light: [119, 169, 82], blossom: [241, 211, 121] },
  autumn: { dark: [105, 55, 38], mid: [173, 94, 45], light: [227, 165, 70], blossom: [250, 211, 133] },
  winter: { dark: [48, 72, 65], mid: [78, 106, 91], light: [128, 153, 127], blossom: [218, 231, 224] },
};
const WOOD = { dark: [54, 38, 31], mid: [105, 70, 46], light: [165, 117, 70] } as const;
const POT = { dark: [66, 49, 45], mid: [125, 83, 66], light: [190, 137, 100] } as const;
const SNOW: Rgb = [231, 238, 234];
const HIGHLIGHT: Rgb = [250, 239, 181];

export function paintBonsai(
  geometry: BonsaiGeometry,
  { season, progress, hover = null }: { season: Season; progress: number; hover?: number | null },
): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(BONSAI_WIDTH * BONSAI_HEIGHT * 4);
  const set = (x: number, y: number, color: Rgb, alpha = 255) => {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || x >= BONSAI_WIDTH || y < 0 || y >= BONSAI_HEIGHT) return;
    const at = (y * BONSAI_WIDTH + x) * 4;
    pixels[at] = color[0];
    pixels[at + 1] = color[1];
    pixels[at + 2] = color[2];
    pixels[at + 3] = alpha;
  };
  const ellipse = (cx: number, cy: number, rx: number, ry: number, color: Rgb) => {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y += 1) {
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x += 1) {
        if (((x - cx) / Math.max(0.5, rx)) ** 2 + ((y - cy) / Math.max(0.5, ry)) ** 2 <= 1.15) {
          set(x, y, color);
        }
      }
    }
  };
  const segment = (a: BonsaiPoint, b: BonsaiPoint, size: number, color: Rgb, xOffset = 0) => {
    const steps = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y), 1);
    for (let i = 0; i <= steps; i += 1) {
      const x = Math.round(a.x + ((b.x - a.x) * i) / steps) + xOffset;
      const y = Math.round(a.y + ((b.y - a.y) * i) / steps);
      for (let dy = -Math.floor(size / 2); dy <= Math.floor((size - 1) / 2); dy += 1) {
        for (let dx = -Math.floor(size / 2); dx <= Math.floor((size - 1) / 2); dx += 1) {
          set(x + dx, y + dy, color);
        }
      }
    }
  };
  const partial = (points: BonsaiPoint[], amount: number) => {
    if (amount <= 0) return [];
    const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i]!.x, p.y - points[i]!.y));
    let remaining = lengths.reduce((a, b) => a + b, 0) * clamp(amount);
    const result = [points[0]!];
    for (let i = 0; i < lengths.length; i += 1) {
      const a = points[i]!;
      const b = points[i + 1]!;
      if (remaining >= lengths[i]!) {
        result.push(b);
        remaining -= lengths[i]!;
      } else {
        const t = lengths[i] === 0 ? 0 : remaining / lengths[i]!;
        result.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, width: b.width });
        break;
      }
    }
    return result;
  };
  const path = (points: BonsaiPoint[], color: Rgb, adjust = 0, xOffset = 0) => {
    for (let i = 1; i < points.length; i += 1) {
      const width = Math.max(1, Math.round((points[i - 1]!.width ?? 1) + adjust));
      segment(points[i - 1]!, points[i]!, width, color, xOffset);
    }
  };

  const trunkProgress = clamp(progress / 0.38);
  const branchProgress = clamp((progress - 0.38) / 0.32);
  const leafProgress = clamp((progress - 0.7) / 0.3);
  for (let x = 40; x <= 88; x += 1) set(x, 107, POT.dark, x % 3 === 0 ? 25 : 45);

  geometry.branches.forEach((branch, index) => {
    const local = clamp(branchProgress * geometry.branches.length - index);
    const points = partial(branch.points, local);
    path(points, WOOD.dark, 1);
    path(points, WOOD.mid);
  });

  const trunk = partial(geometry.trunk, trunkProgress);
  path(trunk, WOOD.dark, 1);
  path(trunk, WOOD.mid, -1);
  for (const p of trunk) {
    const left = p.x - Math.floor((p.width ?? 2) / 2) + 1;
    for (let dy = 0; dy < 2; dy += 1) {
      set(left, p.y - dy, WOOD.light);
      if ((p.width ?? 0) > 5) set(left + 1, p.y - dy, WOOD.light);
    }
  }
  if (trunkProgress > 0.85) {
    const base = geometry.trunk[0]!;
    const roots = clamp((trunkProgress - 0.85) / 0.15);
    for (const end of [
      { x: 51, y: 96 },
      { x: 76, y: 96 },
    ]) {
      const root = partial(
        [
          { ...base, width: 3 },
          { ...end, width: 2 },
        ],
        roots,
      );
      path(root, WOOD.dark, 1);
      path(root, WOOD.mid, -1);
    }
  }

  const palette = PALETTES[season];
  geometry.pads.forEach((leaf, index) => {
    if (leaf.commits === 0) return;
    const local = clamp(leafProgress * geometry.pads.length - index);
    if (local <= 0) return;
    const scale = 0.4 + 0.6 * (1 - (1 - local) ** 2);
    const rx = Math.max(1, Math.round(leaf.rx * scale));
    const ry = Math.max(1, Math.round(leaf.ry * scale));
    ellipse(leaf.x, leaf.y, rx + 1, ry + 1, palette.dark);
    ellipse(leaf.x - rx + 1, leaf.y, Math.max(1, rx - 1), ry, palette.dark);
    ellipse(leaf.x + rx - 1, leaf.y, Math.max(1, rx - 1), ry, palette.dark);
    ellipse(leaf.x, leaf.y - 1, rx, ry, palette.mid);
    ellipse(leaf.x - Math.ceil(rx / 3), leaf.y - ry, Math.max(1, Math.floor(rx * 0.65)), 1, palette.light);
    if (leaf.bloom && local > 0.65) {
      set(leaf.x - 1, leaf.y - ry - 1, palette.blossom);
      set(leaf.x + Math.max(1, rx - 1), leaf.y - ry, palette.blossom);
      set(leaf.x - rx, leaf.y, palette.blossom);
    }
    if (season === 'winter' && local > 0.8) {
      for (let x = leaf.x - rx + 1; x <= leaf.x + rx - 1; x += 1) {
        if ((x + index) % 3 !== 0) set(x, leaf.y - ry - 1, SNOW);
      }
    }
    if (hover === index) {
      for (let x = leaf.x - rx - 1; x <= leaf.x + rx + 1; x += 1) {
        set(x, leaf.y - ry - 2, HIGHLIGHT);
        set(x, leaf.y + ry + 2, HIGHLIGHT);
      }
      for (let y = leaf.y - ry - 1; y <= leaf.y + ry + 1; y += 1) {
        set(leaf.x - rx - 2, y, HIGHLIGHT);
        set(leaf.x + rx + 2, y, HIGHLIGHT);
      }
    }
  });

  for (let y = 97; y <= 105; y += 1) {
    const inset = Math.floor((y - 97) / 4);
    for (let x = 46 + inset; x <= 82 - inset; x += 1) set(x, y, POT.dark);
    for (let x = 48 + inset; x <= 80 - inset; x += 1) set(x, y, POT.mid);
    for (let x = 49 + inset; x <= 52 + inset; x += 1) set(x, y, POT.light);
  }
  for (let x = 43; x <= 85; x += 1) {
    set(x, 93, POT.dark);
    set(x, 94, POT.light);
    set(x, 95, POT.mid);
    set(x, 96, POT.dark);
  }
  for (let x = 49; x <= 79; x += 1) set(x, 95, WOOD.dark);
  for (let x = 51; x <= 56; x += 1) set(x, 106, POT.dark);
  for (let x = 73; x <= 78; x += 1) set(x, 106, POT.dark);
  return pixels;
}
