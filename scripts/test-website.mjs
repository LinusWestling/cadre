// Run the real homepage scripts in Chromium with local assets and deterministic media events.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { app, BrowserWindow } from 'electron';
import worker from '../website/worker.js';

const read = (file) => readFileSync(new URL(`../website/public/${file}`, import.meta.url), 'utf8');
const headers = { 'Content-Type': 'text/html' };
for (const line of read('_headers').trim().split('\n').slice(1)) {
  const split = line.indexOf(':');
  headers[line.slice(0, split).trim()] = line.slice(split + 1).trim();
}

const media = `
  window.matchMedia = () => ({ matches: false });
  window.IntersectionObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(target) {
      if (target.tagName === 'VIDEO')
        window.visible = isIntersecting => this.callback([{ target, isIntersecting }]);
    }
  };
  window.attempts = 0;
  HTMLVideoElement.prototype.play = async () => {
    attempts++;
    if (attempts === 1) throw new DOMException('blocked', 'NotAllowedError');
    if (attempts === 2) throw new DOMException('interrupted', 'AbortError');
    if (attempts === 3) return new Promise((_, reject) => {
      window.rejectLate = () => reject(new DOMException('blocked', 'NotAllowedError'));
    });
  };
  window.framesPending = new Set();
  window.requestAnimationFrame = fn => { framesPending.add(fn); return fn; };
  window.cancelAnimationFrame = fn => framesPending.delete(fn);
`;

async function test() {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { partition: 'website-test', backgroundThrottling: false },
  });
  const wc = win.webContents;
  const beacon = Promise.withResolvers();
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, origin);
    if (pathname === '/download-click') {
      beacon.resolve({ request: req, reply: res });
      return;
    }
    if (pathname === '/docs/') return res.writeHead(200, headers).end(read('docs/index.html'));
    if (pathname === '/') return res.writeHead(200, headers).end(read('index.html'));
    if (pathname === '/home.css')
      return res.writeHead(200, { 'Content-Type': 'text/css' }).end(read('home.css'));
    if (['/home.js', '/waves.js', '/downloads.js'].includes(pathname)) {
      const setup = pathname === '/waves.js' ? media : '';
      return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(setup + read(pathname.slice(1)));
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  wc.session.webRequest.onBeforeRequest((details, done) =>
    done({ cancel: !details.url.startsWith(`${origin}/`) }),
  );
  await win.loadURL(`${origin}/docs/?ignored`);
  await win.loadURL(origin);
  const run = (code) => wc.executeJavaScript(code);
  await run('const findElement = selector => document.querySelector(selector)');
  const click = (selector) => run(`findElement('${selector}').click()`);
  // The page acts on the dialog's close event, which a busy computer can deliver late.
  const answer = (button) =>
    run(`new Promise((resolve) => {
      findElement('dialog.beta').addEventListener('close', () => setTimeout(resolve), { once: true });
      findElement('${button}').click();
    })`);
  await run(`
    const link = findElement('a[data-os="win"]');
    let downloads = 0;
    link.addEventListener('click', event => { event.preventDefault(); downloads++; });
    link.click();
  `);
  // The beta notice comes first. Cancel starts nothing, OK starts the download that was clicked.
  assert.equal(await run('findElement("dialog.beta").open'), true);
  await answer('dialog.beta button[value=""]');
  assert.deepEqual(await run('[downloads, findElement("dialog.beta").open]'), [0, false]);
  await click('a[data-os="win"]');
  await answer('dialog.beta button[value="ok"]');
  assert.deepEqual(await run('[downloads, findElement("dialog.beta").open]'), [1, false]);
  const { request, reply } = await beacon.promise;
  assert.equal(request.headers.referer, undefined);
  assert.equal(request.headers['sec-fetch-mode'], 'cors');
  assert.equal(request.headers.origin, origin);
  assert.equal(request.headers['content-type'], 'application/json');
  const body = await Array.fromAsync(request);
  assert.deepEqual(JSON.parse(Buffer.concat(body).toString()), ['/docs/', 'win']);
  // Model the HTTPS edge only after verifying the actual Origin sent over loopback.
  const secure = origin.replace('http:', 'https:');
  const response = await worker.fetch(
    new Request(secure + request.url, {
      method: request.method,
      headers: { ...request.headers, origin: secure },
      body: Buffer.concat(body),
    }),
  );
  reply.writeHead(response.status).end();
  assert.equal(response.status, 204);

  const offer = () =>
    run(`(() => {
      for (const animation of document.getAnimations()) if (animation.transitionProperty) animation.finish();
      const costs = [...document.querySelectorAll('.costs .cost')];
      const shown = costs.filter((cost) => getComputedStyle(cost).visibility === 'visible');
      return [shown.map((cost) => cost.querySelector('b').textContent).join(), findElement('#pricing').offsetHeight];
    })()`);
  const [yearly, height] = await offer();
  assert.equal(yearly, '$39.99');
  await click('label[for="monthly"]');
  assert.deepEqual(await offer(), ['$4.99', height]);
  await click('label[for="yearly"]');
  assert.deepEqual(await offer(), ['$39.99', height]);

  await click('.watch');
  assert.equal(await run('findElement("dialog").open'), true);
  assert.equal(await run('findElement(".shots img").getAttribute("src")'), '/workspace.png');
  assert.equal(await run('framesPending.size'), 1);
  await click('.next');
  assert.equal(await run('findElement(".shots img").getAttribute("src")'), '/map.png');
  assert.equal(await run('framesPending.size'), 0);
  await click('.zoom-shot');
  assert.equal(await run('findElement(".shots").classList.contains("zoomed")'), true);
  await click('.toggle');
  assert.equal(await run('findElement(".shots").classList.contains("zoomed")'), false);
  await run(`new Promise(resolve => {
    findElement('dialog').addEventListener('close', () => resolve(true), { once: true });
    findElement('.close').click();
  })`);
  assert.equal(await run('framesPending.size'), 0);
  await click('.motion');
  assert.equal(await run('document.documentElement.classList.contains("still")'), true);
  await click('.motion');
  await run('visible(true)');
  const label = () => run('findElement(".film-toggle").ariaLabel');
  assert.equal(await label(), 'Play Agent map');
  await run('visible(false); visible(true)');
  assert.equal(await run('attempts'), 1);
  await click('.film-toggle');
  assert.equal(await run('attempts'), 2);
  assert.equal(await label(), 'Pause Agent map');
  await run('visible(false); visible(true)');
  assert.equal(await run('attempts'), 3);
  await run('visible(false); visible(true); rejectLate()');
  assert.equal(await label(), 'Pause Agent map');
  server.close();
}

setTimeout(() => {
  console.error('Website test timed out');
  app.exit(1);
}, 15000);
app
  .whenReady()
  .then(test)
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
