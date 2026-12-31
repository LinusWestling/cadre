import { readdirSync, readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PROVIDER_IDS } from '../packages/shared/src/index.ts';
import { Avatar, providerHue } from '../packages/ui/src/design/Icon.tsx';

describe('Avatar', () => {
  it('draws the logo, and our own mark for Kimi', () => {
    for (const provider of PROVIDER_IDS) {
      const html = renderToStaticMarkup(createElement(Avatar, { provider }));
      expect(html.startsWith(provider === 'kimi' ? '<span' : '<svg'), provider).toBe(true);
      expect(html, provider).not.toContain('GRADIENT');
    }
  });

  // `.mi` was both Mistral and a menu item, whose padding squeezed its logo to a dot.
  it('uses hue classes no other rule styles', () => {
    const dir = new URL('../packages/ui/src/design/', import.meta.url);
    const css = readdirSync(dir)
      .filter((file) => file.endsWith('.css'))
      .map((file) => readFileSync(new URL(file, dir), 'utf8'))
      .join('\n');
    for (const provider of PROVIDER_IDS)
      expect(
        css.match(new RegExp(`(?<![\\w-])(?<!\\.av)(?<!\\.pdot)\\.${providerHue(provider)}(?![\\w-])`, 'g')),
        provider,
      ).toBeNull();
  });
});
