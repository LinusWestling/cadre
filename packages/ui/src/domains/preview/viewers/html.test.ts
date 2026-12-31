import { expect, it } from 'vitest';
import { missingText } from './html.ts';

it('names the first files a page could not load and counts the rest', () => {
  expect(missingText(['engine.js'])).toBe('Couldn’t load engine.js');
  expect(missingText(['a.js', 'b.css', 'c.webp'])).toBe('Couldn’t load a.js, b.css, c.webp');
  expect(missingText(['a.js', 'b.css', 'c.webp', 'd.png', 'e.png'])).toBe(
    'Couldn’t load a.js, b.css, c.webp and 2 more',
  );
});
