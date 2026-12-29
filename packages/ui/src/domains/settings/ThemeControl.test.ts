import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { defaults, skins } from '../../state/appearance.ts';
import { ThemeControl } from './ThemeControl.tsx';

vi.mock('../../state/app.tsx', () => ({ useApp: () => ({ appearance: defaults }) }));
vi.mock('../../api/context.ts', () => ({ useApiContext: () => ({}) }));

afterEach(() => vi.unstubAllGlobals());

it('shows every skin together when Appearance opens in Studio', () => {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
  const html = renderToStaticMarkup(createElement(ThemeControl, { grouped: true }));
  const thumbnails = [...html.matchAll(/look-thumb"[^>]*data-skin="([^"]+)"/g)];
  expect(thumbnails.map((match) => match[1])).toEqual(skins);
  expect(html).not.toContain('Skin collection');
});
