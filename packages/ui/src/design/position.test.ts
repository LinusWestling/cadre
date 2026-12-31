import { describe, expect, it } from 'vitest';
import { atPoint, type Box, belowAnchor, menuHeight, nearAnchor } from './position.ts';

const box = (left: number, top: number, width: number, height: number): Box => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});
const host = box(100, 50, 1000, 700);

describe('belowAnchor', () => {
  it('sits 6px under the anchor, left-aligned, in host coordinates', () => {
    expect(belowAnchor(box(300, 80, 120, 28), host, 240)).toEqual({ left: 200, top: 64 });
  });
  it('right-aligns to the anchor', () => {
    expect(belowAnchor(box(300, 80, 120, 28), host, 240, 'right')).toEqual({ left: 80, top: 64 });
  });
  it('stays 8px inside the host edges', () => {
    expect(belowAnchor(box(105, 80, 20, 28), host, 240, 'right').left).toBe(8);
    expect(belowAnchor(box(1050, 80, 40, 28), host, 240).left).toBe(752);
  });
});

describe('atPoint', () => {
  it('places the box at the point', () => {
    expect(atPoint(400, 200, host, 240, 100)).toEqual({ left: 300, top: 150 });
  });
  it('keeps the box inside the host', () => {
    expect(atPoint(1090, 740, host, 240, 100)).toEqual({ left: 752, top: 600 });
    expect(atPoint(0, 0, host, 240, 100)).toEqual({ left: 8, top: 8 });
  });
  it('moves the box up when the host gets shorter, so it is placed again after a resize', () => {
    const tall = box(0, 0, 1000, 900);
    const short = box(0, 0, 1000, 500);
    expect(atPoint(400, 780, tall, 360, 208)).toEqual({ left: 400, top: 692 });
    // The same point in the smaller window: the old `top` would put the whole box outside it.
    const { top } = atPoint(400, 780, short, 360, 208);
    expect(top).toBe(292);
    expect(top + 200).toBeLessThanOrEqual(short.height - 8);
  });
});

describe('nearAnchor', () => {
  const tall = box(0, 0, 1000, 600);
  it('opens below with the room left as its max height when it fits', () => {
    expect(nearAnchor(box(100, 100, 80, 28), tall, 240, 200)).toEqual({
      left: 100,
      top: 134,
      maxHeight: 458,
    });
  });
  it('opens above an anchor near the bottom, capped to the room above', () => {
    expect(nearAnchor(box(100, 520, 80, 28), tall, 240, 300)).toEqual({
      left: 100,
      bottom: 86,
      maxHeight: 506,
    });
  });
  it('stays below, scrolling, when below still has more room than above', () => {
    expect(nearAnchor(box(100, 40, 80, 28), tall, 240, 900)).toMatchObject({ top: 74, maxHeight: 518 });
  });
});

describe('menuHeight', () => {
  it('counts the rows, the gaps between them and the frame', () => {
    expect(menuHeight(1)).toBe(50);
    expect(menuHeight(2)).toBe(84);
  });
  it('adds room for each rule above an item', () => {
    expect(menuHeight(4, 1)).toBe(163);
  });
  it('adds room for each heading', () => {
    expect(menuHeight(2, 0, 1)).toBe(112);
  });
  it('keeps a menu opened at the bottom edge inside the window', () => {
    const h = menuHeight(4, 1);
    const { top } = atPoint(500, 745, host, 180, h + 8);
    expect(top + h).toBeLessThanOrEqual(host.height - 8);
  });
});
