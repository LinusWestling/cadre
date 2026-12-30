// Run the real homepage scripts in Chromium with local assets and deterministic media events.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { app, BrowserWindow } from 'electron';

const read = (file) => readFileSync(new URL(`../website/public/${file}`, import.meta.url), 'utf8');
const origin = 'https://website.test';
const headers = new Headers();
for (const line of read('_headers').trim().split('\n').slice(1)) {
  const split = line.indexOf(':');
  headers.set(line.slice(0, split).trim(), line.slice(split + 1).trim());
}
headers.set('Content-Type', 'text/html');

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
  wc.session.protocol.handle('https', (request) => {
    const url = new URL(request.url);
    if (url.origin !== origin) return new Response(null, { status: 404 });
    if (url.pathname === '/') return new Response(read('index.html'), { headers });
    if (['/home.js', '/waves.js'].includes(url.pathname)) {
      const setup = url.pathname === '/waves.js' ? media : '';
      return new Response(setup + read(url.pathname.slice(1)), {
        headers: { 'Content-Type': 'text/javascript' },
      });
    }
    return new Response(null, { status: 404 });
  });
  await win.loadURL(origin);
  const run = (code) => wc.executeJavaScript(code);
  await run('const findElement = selector => document.querySelector(selector)');
  const click = (selector) => run(`findElement('${selector}').click()`);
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
