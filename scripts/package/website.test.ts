import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { assert, expect, it, vi } from 'vitest';
import { APP_SLUG, APP_NAME as name } from '../../packages/shared/src/app.ts';
import { PROVIDERS } from '../../packages/shared/src/domain/agents.ts';

const publicFile = (name: string) => new URL(`../../website/public/${name}`, import.meta.url);

// Decode two passes to include the loop boundary. The original 25 fps file held frames for up to 160 ms.
it.skipIf(spawnSync('ffmpeg', ['-version']).error)('keeps the Agent map moving throughout the loop', () => {
  const result = spawnSync(
    'ffmpeg',
    [
      '-nostdin',
      '-stream_loop',
      '1',
      '-i',
      fileURLToPath(publicFile('agent-map.mp4')),
      '-vf',
      // Measure the rotating orb so the static background doesn't dilute the motion.
      'crop=280:280:44:382,freezedetect=n=-50dB:d=0.075',
      '-f',
      'null',
      '-',
    ],
    { encoding: 'utf8' },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).not.toContain('freeze_start');
});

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

it('links only the newest beta’s published installers and keeps the release fallback for missing assets', async () => {
  const source = readFileSync(new URL('../../website/public/site.js', import.meta.url), 'utf8');
  const links = ['mac', 'linux', 'win'].map((os) => ({ dataset: { os }, href: 'fallback' }));
  const v = '1.3.0-beta.10';
  const assets = [{ name: `${name}-Beta-${v}-mac-arm64.dmg` }, { name: `${name}-Beta-Setup-${v}.exe` }];
  const releases = [
    { tag_name: 'v1.2.9', assets: [] },
    { tag_name: 'v1.3.0-beta.9', assets: [] },
    { tag_name: `v${v}`, assets },
    { tag_name: 'beta-feed', assets: [] },
  ];
  await runInNewContext(source, {
    document: {
      querySelectorAll: (selector: string) => (selector === '[data-os]' ? links : []),
      querySelector: () => null,
      getElementById: () => ({}),
    },
    ResizeObserver: class {
      observe() {}
    },
    fetch: async () => ({ json: () => releases }),
  });
  expect(links[0].href).toContain(`/download/v${v}/${assets[0].name}`);
  expect(links[1].href).toBe('fallback');
  expect(links[2].href).toContain(`/download/v${v}/${assets[1].name}`);
});

it('names the three featured CLIs in the hero and keeps the full list in the popup', () => {
  const page = readFileSync(publicFile('index.html'), 'utf8');
  const menu = page.match(/<section id="providers"[^>]*popover[^>]*>[\s\S]*?<\/ul>/)?.[0];
  assert.isDefined(menu);
  const rest = page.replace(menu, '');
  assert.match(rest, /<button[^>]+popovertarget="providers"/);
  const labels = [...menu.matchAll(/<\/svg>([^<]+)<\/li>/g)].map(([, label]) => label.trim());
  expect(labels).toHaveLength(menu.match(/<li>/g)?.length ?? 0);
  const expected = Object.values(PROVIDERS).map(({ label }) => label);
  assert.deepEqual(labels.sort(), expected.sort());
  assert.match(rest, /Run Claude Code, Codex, Gemini and more side by side/);
  for (const name of expected) {
    if (!['Claude Code', 'Codex', 'Gemini'].includes(name)) assert.ok(!rest.includes(name), name);
  }
});

it('each workspace view has an independent section, in the same order as the tour', () => {
  const page = readFileSync(publicFile('index.html'), 'utf8');
  const sections = [
    ...page
      .replace(/<section id="providers"[\s\S]*?<\/section>/, '')
      .matchAll(/<section[^>]*\sid="([^"]+)"[^>]*>([\s\S]*?)<\/section>/g),
  ].slice(0, 4);
  assert.deepEqual(
    sections.map(([, id]) => id),
    ['chat', 'agent-map', 'review', 'preview'],
  );
  const views = ['workspace', 'map', 'review', 'preview'];
  const script = readFileSync(publicFile('home.js'), 'utf8');
  for (const [, shot] of page.matchAll(/data-see="([a-z]+)"/g)) {
    expect(readFileSync(publicFile(`${shot}.png`)).length).toBeGreaterThan(0);
  }
  const slides = script.slice(script.indexOf('const slides = {'));
  let previous = -1;
  for (const [index, name] of views.entries()) {
    const section = sections[index][2];
    assert.ok(section.includes(`data-see="${name}"`));
    const image = name === 'map' ? 'agent-map.mp4' : `${name}.png`;
    assert.ok(section.includes(`src="/${image}"`));
    assert.ok(readFileSync(publicFile(image)).length > 0);
    const position = slides.indexOf(`  ${name}:`);
    assert.ok(position > previous);
    previous = position;
  }
});

it('links the nine canonical pages, including on-site docs, with unique search and sharing metadata', () => {
  const read = (file: string) => readFileSync(publicFile(file), 'utf8');
  const host = `https://${APP_SLUG}.norrbits.com`;
  const sitemap = read('sitemap.xml');
  const paths = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map(([, href]) => new URL(href).pathname);
  expect(new Set(paths).size).toBe(9);
  for (const legal of ['/terms/', '/privacy/']) expect(paths).toContain(legal);
  expect(paths).toContain('/docs/');
  expect(read('robots.txt')).toContain(`Sitemap: ${host}/sitemap.xml`);
  const titles = new Set();
  const descriptions = new Set();
  const index = read('index.html');
  for (const path of paths) {
    const html = read(`${path.slice(1)}index.html`);
    expect(sitemap).toContain(`<loc>${host}${path}</loc>`);
    if (path !== '/') expect(index).toContain(`href="${path}"`);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain(`rel="canonical" href="${host}${path}"`);
    expect(html).toContain(`property="og:url" content="${host}${path}"`);
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toContain(`property="og:image" content="${host}/social.png"`);
    const title = html.match(/<title>(.+?)<\/title>/)?.[1];
    const description = html.match(/name="description"\s+content="(.+?)"/)?.[1];
    assert.isDefined(title);
    assert.isDefined(description);
    titles.add(title);
    descriptions.add(description);
    for (const [, href] of html.matchAll(/href="(\/[^"#]*\/)(?:#[^"]*)?"/g)) expect(paths).toContain(href);
    expect(html).toContain(`href="${path === '/' ? '' : '/'}#download"`);
  }
  expect(titles.size).toBe(paths.length);
  expect(descriptions.size).toBe(paths.length);
  const schema = JSON.parse(
    index.match(/<script type="application\/ld\+json">([\s\S]+?)<\/script>/)?.[1] ?? '{}',
  );
  expect(schema['@graph'].map((node: Record<string, string>) => node['@type'])).toEqual([
    'Organization',
    'WebSite',
    'SoftwareApplication',
  ]);
  expect(readFileSync(publicFile('social.png')).length).toBeGreaterThan(0);
});

it('shows Connect pricing without JavaScript and does not offer checkout', () => {
  const page = readFileSync(publicFile('index.html'), 'utf8');
  const section = page.match(/<section id="pricing"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? '';
  expect(section).not.toMatch(/ hidden/);
  expect(page).toContain('<a href="#pricing">Pricing</a>');
  expect(section).toContain('$4.99');
  expect(section).toContain('$39.99');
  expect(section).toMatch(/14 days free<\/strong> for new subscribers/);
  expect(section).toMatch(/id="yearly"[^>]*\schecked/);
  const plans = section.match(/<article[\s\S]*?<\/article>/g) ?? [];
  expect(plans).toHaveLength(2);
  // Only the app knows which Connect account a purchase belongs to, so every button leads to the download.
  for (const plan of plans) {
    const links = [...plan.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map(([, href]) => href);
    expect(links).toEqual(['#download']);
  }
  // Visitors cannot get the iPhone app yet, so nothing may promise it today.
  expect(plans[1]).toMatch(/<h3[^>]*>[^<]*Connect <span class="soon">Coming soon<\/span><\/h3>/);
  expect(section).not.toMatch(/pair your iPhone/i);
  for (const path of ['index', 'features/mobile/index', 'compare/conductor/index']) {
    const text = readFileSync(publicFile(`${path}.html`), 'utf8').replace(/ class="[^"]*"/g, '');
    expect(text).toMatch(/coming soon/i);
    // The desktop app is in beta and says so; the iPhone app's test build is not offered.
    expect(text).not.toMatch(/testflight/i);
    if (path !== 'index') expect(text).not.toMatch(/beta/i);
  }
  expect(section).not.toMatch(/buy now|subscribe now|checkout/i);
  expect(page).not.toMatch(/rev\.cat|stripe/i);
});

it('does not steer people to paying on the web on the pages that the phone apps open', () => {
  for (const path of ['terms', 'privacy']) {
    const page = readFileSync(publicFile(`${path}/index.html`), 'utf8');
    expect(page).not.toMatch(/in (the|your) browser|on the web|subscribe on|cheaper|#pricing|rev\.cat|[$€]/i);
  }
  expect(readFileSync(publicFile('index.html'), 'utf8')).not.toMatch(/subscribe on the computer/i);
});

it('says how long the relay keeps an account, also after a payment link', () => {
  // apps/connect/PROTOCOL.md, Retention, in the backend repository.
  const page = readFileSync(publicFile('privacy/index.html'), 'utf8');
  expect(page).toContain('never paired a phone is deleted after 24 hours');
  expect(page).toContain('until 180 days after the paid period');
  expect(page).toContain('kept until you turn Connect off there');
});

it('redirects HTTP with its query intact, serves HTTPS and counts only recognized download clicks', async () => {
  const { default: worker } = await import('../../website/worker.js');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const base = `https://${APP_SLUG}.norrbits.com`;
  const env = { ASSETS: { fetch: () => new Response('guide') } };
  try {
    const redirect = await worker.fetch(new Request(`http://${APP_SLUG}.norrbits.com/docs/?x=1`), env);
    expect(redirect.status).toBe(308);
    expect(redirect.headers.get('Location')).toBe(`${base}/docs/?x=1`);
    expect(await (await worker.fetch(new Request(`${base}/docs/`), env)).text()).toBe('guide');
    const click = async (landing: string, platform: string, origin = base) => {
      const body = JSON.stringify([landing, platform]);
      const request = new Request(`${base}/download-click`, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Length': String(body.length) },
        body,
      });
      return (await worker.fetch(request, env)).status;
    };
    expect(await click('/docs/?query', 'mac')).toBe(400);
    expect(await click('/', 'invalid')).toBe(400);
    expect(await click('/', 'win', 'https://other.example')).toBe(400);
    expect(log).not.toHaveBeenCalled();
    for (const [, href] of readFileSync(publicFile('sitemap.xml'), 'utf8').matchAll(/<loc>(.*?)<\/loc>/g)) {
      const path = new URL(href).pathname;
      expect(await click(path, 'linux')).toBe(204);
      expect(log).toHaveBeenLastCalledWith({ event: 'download-click', landing: path, platform: 'linux' });
    }
  } finally {
    log.mockRestore();
  }
});

it('attributes a download to the first path in a tab even after returning home', async () => {
  const storage = new Map<string, string>();
  const calls: [string, Blob][] = [];
  const script = readFileSync(publicFile('downloads.js'), 'utf8');
  for (const pathname of ['/docs/', '/']) {
    runInNewContext(script, {
      Blob,
      location: { pathname, search: '?private=ignored' },
      sessionStorage: { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) },
      document: {
        querySelectorAll: () =>
          pathname === '/'
            ? [{ dataset: { os: 'win' }, addEventListener: (_: string, click: () => void) => click() }]
            : [],
      },
      navigator: { sendBeacon: (url: string, data: Blob) => calls.push([url, data]) },
    });
  }
  expect(calls).toHaveLength(1);
  const [[url, data]] = calls;
  expect(url).toBe('/download-click');
  expect(data.type).toBe('application/json');
  expect(await data.text()).toBe('["/docs/","win"]');
});

it('offers lighter previews while the tour keeps its full-size screenshots', () => {
  const page = readFileSync(publicFile('index.html'), 'utf8');
  for (const image of ['workspace', 'review', 'preview']) {
    expect(page).toContain(`srcset="/${image}.webp 1280w, /${image}.png 2560w"`);
    expect(readFileSync(publicFile(`${image}.webp`)).length).toBeLessThan(
      readFileSync(publicFile(`${image}.png`)).length,
    );
  }
  expect(page).toContain('poster="/graph.webp"');
  expect(readFileSync(publicFile('graph.webp')).length).toBeGreaterThan(0);
});
