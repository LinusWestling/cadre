import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, symlink, truncate, writeFile } from 'node:fs/promises';
import { createServer, get } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { namedFiles, PageServer } from '../packages/daemon/src/modules/preview/pages.ts';
import { tempDir } from '../packages/daemon/test/support/tmp.ts';

const chrome = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => p && existsSync(p));

const stops: Array<() => unknown> = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

const POLL = { timeout: 10_000 };
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

/**
 * Show `file` of a checkout with `files` (a number makes an empty file of that size) in real Chrome, framed as the app frames it, and return what the page
 * posted, what Preview is told is missing, and every request the app got. `APP` in a file becomes the app's own origin.
 */
async function show(
  file: string,
  files: Record<string, string | Buffer | number>,
  links: Record<string, string> = {},
) {
  if (!chrome) throw new Error('Set CHROME_BIN for the HTML preview test');
  const hits: string[] = [];
  let index = '';
  let answer: (result: unknown) => void;
  const answered = new Promise((resolve) => {
    answer = resolve;
  });
  const app = createServer((req, res) => {
    if (req.url === '/answer') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        res.end();
        answer(JSON.parse(body));
      });
      return;
    }
    hits.push(req.url ?? '');
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('content-type', 'text/html').end(req.url === '/' ? index : 'app');
  });
  await new Promise<void>((ready) => app.listen(0, '127.0.0.1', ready));
  stops.push(() => app.close());
  const origin = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

  const root = await tempDir('preview-checkout-');
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    const at = path.join(root, name);
    if (typeof content === 'number') {
      await writeFile(at, '');
      await truncate(at, content);
    } else await writeFile(at, typeof content === 'string' ? content.replaceAll('APP', origin) : content);
  }
  for (const [name, target] of Object.entries(links)) await symlink(target, path.join(root, name));

  let missing: string[] = [];
  const pages = new PageServer((_id, now) => {
    missing = now;
  });
  stops.push(() => pages.stop());
  const { url } = await pages.open(path.join(root, file), root);
  // The same attributes as HtmlViewer. The app's own data stands in for its token.
  index = `<!doctype html><body><script>
    localStorage.token = 'secret';
    onmessage = e => fetch('/answer', { method: 'POST', body: JSON.stringify(e.data) });
  </script><iframe sandbox="allow-scripts" referrerpolicy="no-referrer" src="${url}"></iframe>`;
  const browser = spawn(
    chrome,
    [
      '--headless',
      '--no-first-run',
      '--disable-background-networking',
      `--user-data-dir=${await tempDir('preview-chrome-')}`,
      '--remote-debugging-port=0',
      origin,
    ],
    { stdio: 'ignore' },
  );
  stops.push(async () => {
    const gone = once(browser, 'exit');
    if (browser.kill()) await gone;
  });
  return { result: await answered, missing: () => [...missing].sort(), hits };
}

/** What the page server answers for a name, as the browser would ask for it once the page resolved it. */
const statusOf = (url: string) =>
  new Promise<number>((resolve, reject) => {
    get(url, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    }).on('error', reject);
  });

it('reads the names of a large page in one pass', () => {
  // An unterminated tag once made every `<` after it rescan the rest of the document: a minute per megabyte.
  const started = Date.now();
  expect(namedFiles('<img '.repeat(200_000), 'docs/index.html').size).toBe(0);
  expect(Date.now() - started).toBeLessThan(1000);
});

it('reaches every image a page names, however it is written', async () => {
  const root = await tempDir('preview-named-');
  for (const dir of ['docs', 'shared']) await mkdir(path.join(root, dir), { recursive: true });
  for (const name of ['logo.gif', 'wide.gif', 'tall.gif', 'poster.gif'])
    await writeFile(path.join(root, 'shared', name), PIXEL);
  await writeFile(
    path.join(root, 'docs', 'index.html'),
    [
      '<img src="..\\shared\\logo.gif">',
      '<img srcset="../shared/wide.gif 1x, ../shared/tall.gif 2x">',
      '<video poster="../shared/poster.gif"></video>',
      '<script src="../shared/nothing.js"></script>',
    ].join(''),
  );
  const pages = new PageServer(() => {});
  stops.push(() => pages.stop());
  const { id, url } = await pages.open(path.join(root, 'docs', 'index.html'), root);
  const own = `${new URL(url).origin}/page/${id}/`;
  // A backslash is a separator to the browser, a srcset names a file per candidate, and a poster is an image.
  for (const name of ['logo.gif', 'wide.gif', 'tall.gif', 'poster.gif'])
    expect(await statusOf(`${own}shared/${name}`), name).toBe(200);
  // Only images and styles may lie outside the page's folder, wherever the page names them.
  expect(await statusOf(`${own}shared/nothing.js`)).toBe(404);
});

it('refuses a page that opens while the server is stopping', async () => {
  const root = await tempDir('preview-stop-');
  await writeFile(path.join(root, 'index.html'), '<p>Hi</p>');
  const pages = new PageServer(() => {});
  stops.push(() => pages.stop());
  const opening = pages.open(path.join(root, 'index.html'), root);
  await pages.stop();
  await expect(opening).rejects.toThrow('shutting down');
});

// Only a browser applies the policy, runs scripts in order and navigates after a link handler.
// The Linux CI runner includes Chrome. Other local environments can point CHROME_BIN at Chromium.
const inChrome = it.skipIf(!chrome && !process.env.CI);

inChrome('runs a page with the scripts, styles, images and fonts beside it', { timeout: 30000 }, async () => {
  const { result, missing } = await show('docs/report/index.html', {
    'docs/report/index.html': `<!doctype html><head>
      <link rel="stylesheet" href="css/style.css"><link rel="stylesheet" href="../shared.css">
      <script defer src="first.js"></script><script defer src="js/second.js?v=2"></script>
      <script type="module" src="js/module.js"></script>
      </head><body><p>Hi</p><img id="logo" src="../logo.gif">`,
    'docs/report/first.js': `const order = [document.querySelector('p') ? 'parsed' : 'too early'];
      const text = '</script><b>not markup</b>';`,
    'docs/report/js/second.js': `order.push('second', text.length, document.querySelectorAll('b').length);
      onload = async () => {
        const image = new Image();
        const name = ['run', 'time'].join('-');
        image.src = \`img/\${name} é.gif\`;
        await image.decode();
        const css = getComputedStyle(document.querySelector('p'));
        top.postMessage([order, window.fromModule, image.naturalWidth, css.color, css.fontStyle, logo.naturalWidth], '*');
      };`,
    'docs/report/js/module.js': `import { value } from './part.js'; window.fromModule = value;`,
    'docs/report/js/part.js': 'export const value = 7;',
    'docs/report/css/style.css': `@import "more.css"; p { background: url(../img/bg.gif) }
      body { background: url("../img/gone.gif") }`,
    'docs/report/css/more.css': 'p { color: rgb(1, 2, 3) }',
    'docs/report/img/bg.gif': PIXEL,
    'docs/report/img/run-time é.gif': PIXEL,
    // Styles and images the HTML itself names may lie elsewhere in the checkout.
    'docs/shared.css': 'p { font-style: italic }',
    'docs/logo.gif': PIXEL,
  });
  expect(result).toEqual([['parsed', 'second', 26, 0], 7, 1, 'rgb(1, 2, 3)', 'italic', 1]);
  await expect.poll(missing, POLL).toEqual(['img/gone.gif']);
});

inChrome('names what a page could not load', { timeout: 30000 }, async () => {
  const { result, missing } = await show('docs/index.html', {
    'docs/index.html': `<script src="gone.js"></script><script src="../outside.js"></script>
      <script src="https://cdn.example.invalid/lib.js?x=1"></script>
      <script src="big.js"></script><script src="large.js"></script><link rel="stylesheet" href="/root.css">
      <script>fetch('data.json').catch(() => {}); onload = () => top.postMessage(window.large, '*')</script>`,
    'docs/big.js': 100 * 1024 * 1024 + 1,
    'docs/large.js': `//${'x'.repeat(8 * 1024 * 1024)}\nwindow.large = true`,
    'docs/data.json': '{}',
    'outside.js': '1',
  });
  // A big script still runs.
  expect(result).toBe(true);
  await expect
    .poll(missing, POLL)
    .toEqual([
      '../outside.js',
      '/root.css',
      'big.js (over 100 MB)',
      'cdn.example.invalid/lib.js',
      'data.json',
      'gone.js',
    ]);
});

inChrome(
  'keeps the page away from the network, storage, the app and other files',
  { timeout: 30000 },
  async () => {
    const outside = await tempDir('preview-outside-');
    await writeFile(path.join(outside, 'secret.js'), 'window.leaked = "outside the checkout"');
    const { result, hits } = await show(
      'docs/index.html',
      {
        'docs/index.html': '<script src="probe.js"></script>',
        'docs/probe.js': `
        const attempt = async (run) => {
          try {
            const late = new Promise((_, no) => setTimeout(no, 1000));
            return ['open', String(await Promise.race([run(), late]))];
          } catch { return 'blocked' }
        };
        const element = (tag, props) => new Promise((ok, no) => {
          document.head.append(Object.assign(document.createElement(tag), props, { onload: ok, onerror: no }));
        });
        const load = (src) => attempt(() => element('script', { src }));
        onload = async () => {
          const results = {
            origin: window.origin,
            fetchOwn: await attempt(() => fetch('probe.js')),
            fetchApp: await attempt(() => fetch('APP/api/leak')),
            image: await attempt(() => new Promise((ok, no) => {
              Object.assign(new Image(), { onload: ok, onerror: no, src: 'APP/leak.gif' });
            })),
            socket: await attempt(() => new Promise((ok, no) => {
              const s = new WebSocket('APP/ws'.replace('http', 'ws')); s.onopen = ok; s.onerror = no;
            })),
            beacon: await attempt(() => navigator.sendBeacon('APP/beacon', 'x') || Promise.reject()),
            worker: await attempt(() => new Promise((ok, no) => {
              const w = new Worker(URL.createObjectURL(new Blob(['postMessage(1)']))); w.onmessage = ok; w.onerror = no;
            })),
            rtc: typeof RTCPeerConnection,
            storage: await attempt(() => localStorage.length),
            cookie: await attempt(() => document.cookie),
            database: await attempt(() => new Promise((ok, no) => {
              const r = indexedDB.open('x'); r.onsuccess = ok; r.onerror = no;
            })),
            parent: await attempt(() => parent.document.body),
            app: await attempt(() => top.localStorage.token),
            popup: String(window.open('APP/popup')),
            siblingFolder: await load('../other/secret.js'),
            encoded: await load('..%2Fother%2Fsecret.js'),
            linkInside: await load('inside.js'),
            linkOutside: await load('outside.js'),
            git: await load('.git/config.js'),
            env: await load('.env.js'),
            noId: await load('/page/wrong/docs/probe.js'),
            leaked: window.leaked ?? null,
          };
          top.postMessage(results, '*');
          setTimeout(() => { location.href = 'APP/navigated?' + 'data'; }, 50);
        };`,
        'docs/.git/config.js': 'window.leaked = "git"',
        'docs/.env.js': 'window.leaked = "env"',
        'other/secret.js': 'window.leaked = "another folder"',
      },
      { 'docs/inside.js': '../other/secret.js', 'docs/outside.js': path.join(outside, 'secret.js') },
    );
    expect(result).toEqual({
      origin: 'null',
      fetchOwn: 'blocked',
      fetchApp: 'blocked',
      image: 'blocked',
      socket: 'blocked',
      beacon: expect.anything(),
      worker: 'blocked',
      rtc: 'undefined',
      storage: 'blocked',
      cookie: 'blocked',
      database: 'blocked',
      parent: 'blocked',
      app: 'blocked',
      popup: 'null',
      siblingFolder: 'blocked',
      encoded: 'blocked',
      linkInside: 'blocked',
      linkOutside: 'blocked',
      git: 'blocked',
      env: 'blocked',
      noId: 'blocked',
      leaked: null,
    });
    // Time for the navigation, and for a request that was only queued.
    await new Promise((ready) => setTimeout(ready, 500));
    // Whatever an API returned, nothing but the app's own page was ever asked for.
    expect(hits.filter((url) => url !== '/' && url !== '/favicon.ico')).toEqual([]);
  },
);

inChrome('keeps the page alive across link clicks', { timeout: 30000 }, async () => {
  const { result } = await show('index.html', {
    'other.html': 'Another page',
    'index.html': `<head></head><body>
      <a href="#details">Details</a><button onclick="this.textContent='working'">Try</button>
      <div id="details"></div>
      <script>
        onload = () => {
          document.links[0].click();
          const first = location.hash;
          document.links[0].href = '#second';
          document.links[0].click();
          const a = document.createElement('a');
          document.body.append(a);
          a.innerHTML = '<span>Change tab</span>';
          let clicks = 0;
          a.onclick = () => { clicks++ };
          const results = ['other.html', 'https://example.invalid/', ''].map(href => {
            a.setAttribute('href', href);
            return a.firstChild.dispatchEvent(new MouseEvent('click', { bubbles:true, cancelable:true, composed:true }));
          });
          a.onclick = event => {
            if (event.defaultPrevented) return;
            event.preventDefault();
            a.textContent = 'handled';
          };
          a.click();
          const button = document.querySelector('button');
          button.click();
          top.postMessage([first, location.hash, clicks, results, a.textContent, button.textContent], '*');
        };
      </script>`,
  });
  expect(result).toEqual(['#details', '#second', 3, [false, false, false], 'handled', 'working']);
});
