import { expect, it } from 'vitest';
import type { PreviewSelection } from '../../state/previewLink.ts';
import { navigate, returnTransform, viewKey, waitsBehind } from './navigation.ts';

it('keeps the dev frame while browsing files until a new destination is chosen', () => {
  const dev = { t: 'dev' } as const;
  expect(navigate(dev, 'files')).toBe(dev);
  expect(navigate(dev, 'dev')).toBe(dev);
  expect(navigate(dev, 'outputs')).toEqual({ t: 'outputs' });
  expect(navigate({ t: 'outputs' }, 'dev')).toEqual(dev);
});
it('returns from a resized viewer to the current card and skips missing geometry', () => {
  const viewer = { left: 300, top: 50, width: 800, height: 600 };
  const card = { left: 525, top: 250, width: 200, height: 150 };
  expect(returnTransform(viewer, card)).toBe('translate(-225px,-200px) scale(4,4)');
  expect(returnTransform(viewer, { ...card, width: 0 })).toBeUndefined();
  expect(returnTransform({ ...viewer, height: 0 }, card)).toBeUndefined();
});
it('loads a file from the lists behind the current page, and unfolds one with an origin at once', () => {
  const item = { id: 'repo:a.md' } as PreviewSelection;
  expect(waitsBehind({ t: 'file', item })).toBe(true);
  // null: opened from the chat with the keyboard. Arriving on the previous file would be wrong.
  expect(waitsBehind({ t: 'file', item, origin: null })).toBe(false);
  expect(waitsBehind({ t: 'outputs' })).toBe(false);
  expect(viewKey({ t: 'file', item })).toBe(viewKey({ t: 'file', item: { ...item } }));
});
