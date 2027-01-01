import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { defaults, skins } from '../../state/appearance.ts';
import { AppearancePreview, Thumbnail } from './AppearancePreview.tsx';

afterEach(() => vi.unstubAllGlobals());

it.each(skins)('scopes %s to the preview and thumbnail without touching the application', (skin) => {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
  const value = { ...defaults, skin, off: true, compact: true, base: 'Plum' as const };
  const scene = renderToStaticMarkup(createElement(AppearancePreview, { value }));
  const thumb = renderToStaticMarkup(createElement(Thumbnail, { value }));
  for (const html of [scene, thumb]) {
    expect(html).toContain(`data-skin="${skin}"`);
    expect(html).toContain('data-accent="none"');
    expect(html).toContain('data-theme="dark"');
    expect(html).toContain('data-base="Plum"');
    expect(html).toContain('data-density="compact"');
    expect(html).toContain(`--skin-level:${value.levels[skin] / 100}`);
  }
  expect(scene).toContain('Preview workspace');
  expect(thumb).not.toContain('button');
});
it('lets the gallery compare controls in an explicitly light scheme on a dark system', () => {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
  const html = renderToStaticMarkup(
    createElement(AppearancePreview, {
      components: true,
      value: { ...defaults, theme: 'light', off: false },
    }),
  );
  expect(html).toContain('data-theme="light"');
  expect(html).not.toContain('data-accent="none"');
  expect(html).not.toContain('button');
  expect(html).toContain('appearance-composer');
});
