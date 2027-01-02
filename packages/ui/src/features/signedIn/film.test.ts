import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type Box, film } from './film.ts';

/** A canvas that only remembers where the squares were drawn. */
let squares: [number, number][];
const size = { clientWidth: 1100, clientHeight: 700, width: 0, height: 0 };
const pen = {
  ...{ globalAlpha: 1, fillStyle: '', setTransform() {} },
  clearRect: () => {
    squares = [];
  },
  fillRect: (x: number, y: number, w: number) => {
    if (pen.globalAlpha > 0.01) squares.push([x + w / 2, y + w / 2]);
  },
};
const canvas = { ...size, getContext: () => pen } as unknown as HTMLCanvasElement;
const curtain = { style: {} } as HTMLElement;
const pane: Box = [300, 60, 760, 600, 12];
const frames: readonly [Box[], Box[], Box[]] = [[[1040, 10, 36, 36, 18]], [[10, 60, 240, 600, 12]], [pane]];
const places = () => ({ frames });

beforeEach(() => {
  squares = [];
  vi.stubGlobal('getComputedStyle', () => ({ color: 'red' }));
  vi.stubGlobal('devicePixelRatio', 2);
});
afterEach(() => vi.unstubAllGlobals());

it('hides the screen, comes from the left, and opens into what stands below', () => {
  const { at } = film({ curtain, canvas, places, calm: false });
  const picture = (time: number) => {
    expect(at(time, 16, 0, 0)).toBe(true);
    return squares;
  };
  expect(picture(0)).toEqual([]);
  expect(curtain.style.opacity).toBe('0');
  const coming = picture(380);
  expect(curtain.style.opacity).toBe('1');
  expect(coming.length).toBeGreaterThan(50);
  expect(Math.max(...coming.map(([x]) => x))).toBeLessThan(1100 / 2);

  // Nearly there, the points lie on the frames and nowhere else.
  const near = ([px, py]: [number, number]) =>
    frames.flat().some(([x, y, w, h]) => {
      const inside = (by: number) => px > x - by && px < x + w + by && py > y - by && py < y + h + by;
      return inside(6) && !(w > 100 && inside(-12));
    });
  const arrived = picture(1100);
  expect(arrived.filter(near).length / arrived.length).toBeGreaterThan(0.95);
  picture(1200);
  expect(Number(curtain.style.opacity)).toBeLessThan(0.1);
  expect(at(1230, 16, 0, 0)).toBe(false);
});

it('works with nothing to open into', () => {
  const { at } = film({ curtain, canvas, places: () => ({ frames: [[], [], []] }), calm: false });
  for (let time = 0; time < 1230; time += 100) expect(at(time, 16, 1, -1)).toBe(true);
});

it('only fades when things should not move', () => {
  const { at } = film({ curtain, canvas, places, calm: true });
  const shade = (time: number) => at(time, 16, 0, 0) && Number(curtain.style.opacity);
  expect([shade(0), shade(180), shade(360)]).toEqual([0, 1, false]);
  expect(squares).toEqual([]);
});
