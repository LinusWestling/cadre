import { expect, it } from 'vitest';
import { devices, frameBounds, widthKey } from './viewport.ts';

it('fits each device to its stage and restores the requested size after shrinking', () => {
  expect(devices.map((d) => frameBounds(1000, d.width).width)).toEqual([1000, 768, 375]);
  expect(frameBounds(282, 375)).toEqual({ min: 282, max: 282, width: 282 });
  expect(frameBounds(600, 768).width).toBe(600);
  expect(frameBounds(950, 768).width).toBe(768);
  expect(frameBounds(700, 20).width).toBe(320);
});
it('steps the width with the keyboard without exceeding either bound', () => {
  expect(widthKey('ArrowRight', 375, 320, 720)).toBe(391);
  expect(widthKey('ArrowLeft', 324, 320, 720)).toBe(320);
  expect(widthKey('ArrowRight', 710, 320, 720)).toBe(720);
  expect(widthKey('Home', 600, 320, 720)).toBe(320);
  expect(widthKey('End', 600, 320, 720)).toBe(720);
  expect(widthKey('Tab', 600, 320, 720)).toBeNull();
});
