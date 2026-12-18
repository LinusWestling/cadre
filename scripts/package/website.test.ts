import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { APP_NAME as name } from '../../packages/shared/src/app.ts';

it('links only published installers and keeps the release fallback for missing assets', async () => {
  const source = readFileSync(new URL('../../website/public/site.js', import.meta.url), 'utf8');
  const links = ['mac', 'linux', 'win'].map((os) => ({ dataset: { os }, href: 'fallback' }));
  const assets = [{ name: `${name}-1.2.3-mac-arm64.dmg` }, { name: `${name}-Setup-1.2.3.exe` }];
  await runInNewContext(source, {
    document: {
      querySelectorAll: (selector: string) => (selector === '[data-os]' ? links : []),
      querySelector: () => ({}),
      getElementById: () => ({}),
    },
    ResizeObserver: class {
      observe() {}
    },
    fetch: async () => ({ json: () => ({ tag_name: 'v1.2.3', assets }) }),
  });
  expect(links[0].href).toContain(`/download/v1.2.3/${assets[0].name}`);
  expect(links[1].href).toBe('fallback');
  expect(links[2].href).toContain(`/download/v1.2.3/${assets[1].name}`);
});
