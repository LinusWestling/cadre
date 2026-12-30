import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { assert, expect, it } from 'vitest';
import { APP_SLUG, APP_NAME as name } from '../../packages/shared/src/app.ts';
import { PROVIDERS } from '../../packages/shared/src/domain/agents.ts';

const publicFile = (name: string) => new URL('../../website/public/' + name, import.meta.url);

it('publishes the README download target on the custom domain only', () => {
  const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const host = `${APP_SLUG}.norrbits.com`;
  expect(read('README.md')).toContain(`[Download ${name}](https://${host}/#download)`);
  const html = read('website/public/index.html');
  expect(html).toContain('id="download"');
  expect(html).toContain(`rel="canonical" href="https://${host}/"`);
  expect(JSON.parse(read('website/wrangler.json'))).toMatchObject({
    routes: [{ pattern: host, custom_domain: true }],
    workers_dev: false,
    preview_urls: false,
    assets: { directory: './public' },
  });
});

it('links only published installers and keeps the release fallback for missing assets', async () => {
  const source = readFileSync(new URL('../../website/public/site.js', import.meta.url), 'utf8');
  const links = ['mac', 'linux', 'win'].map((os) => ({ dataset: { os }, href: 'fallback' }));
  const assets = [{ name: `${name}-1.2.3-mac-arm64.dmg` }, { name: `${name}-Setup-1.2.3.exe` }];
  await runInNewContext(source, {
    document: {
      querySelectorAll: (selector: string) => (selector === '[data-os]' ? links : []),
      querySelector: () => null,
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

it('shows the full provider list only in the provider popup', () => {
  const page = readFileSync(publicFile('index.html'), 'utf8');
  const menu = page.match(/<section id="providers"[^>]*popover[^>]*>[\s\S]*?<\/ul>/)?.[0];
  assert.isDefined(menu);
  const rest = page.replace(menu, '');
  assert.match(rest, /<button[^>]+popovertarget="providers"/);
  const labels = [...menu.matchAll(/<\/svg>([^<]+)<\/li>/g)].map(([, label]) => label.trim());
  expect(labels).toHaveLength(menu.match(/<li>/g)?.length ?? 0);
  const expected = Object.values(PROVIDERS).map(({ label }) => label);
  assert.deepEqual(labels.sort(), expected.sort());
  for (const name of expected) assert.ok(!rest.includes(name), name);
});

it('each workspace view has an independent section, in the same order as the tour', () => {
  const page = readFileSync(publicFile('index.html'), 'utf8');
  const sections = [
    ...page
      .replace(/<section id="providers"[\s\S]*?<\/section>/, '')
      .matchAll(/<section[^>]*\sid="([^"]+)"[^>]*>([\s\S]*?)<\/section>/g),
  ].slice(0, 5);
  assert.deepEqual(
    sections.map(([, id]) => id),
    ['chat', 'agent-map', 'plan', 'review', 'preview'],
  );
  const views = ['workspace', 'map', 'plan', 'review', 'preview'];
  const script = readFileSync(publicFile('home.js'), 'utf8');
  for (const [, shot] of page.matchAll(/data-see="([a-z]+)"/g)) {
    expect(readFileSync(publicFile(shot + '.png')).length).toBeGreaterThan(0);
  }
  const slides = script.slice(script.indexOf('const slides = {'));
  let previous = -1;
  for (const [index, name] of views.entries()) {
    const section = sections[index][2];
    assert.ok(section.includes('data-see="' + name + '"'));
    const image = name === 'map' ? 'agent-map.mp4' : name + '.png';
    assert.ok(section.includes('src="/' + image + '"'));
    assert.ok(readFileSync(publicFile(image)).length > 0);
    const position = slides.indexOf('  ' + name + ':');
    assert.ok(position > previous);
    previous = position;
  }
});
