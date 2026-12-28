import { expect, it } from 'vitest';
import { paneBounds } from './SplitPane.tsx';

it('reserves the reading pane and restores the preferred width as the window grows', () => {
  const sizes = [1200, 900, 640, 300, 1200].map((w) => paneBounds(w, 240, 480, 500).size);
  expect(sizes).toEqual([500, 420, 160, 0, 500]);
  expect(paneBounds(580, 120, 190, 20)).toEqual({ min: 120, max: 390, size: 120 });
});
