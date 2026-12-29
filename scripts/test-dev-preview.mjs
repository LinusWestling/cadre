// npm run build -w @aieditor/desktop && npx electron scripts/test-dev-preview.mjs
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { app, BrowserWindow, nativeImage } from 'electron';
import { drivePreview } from '../apps/desktop/dist/preview.js';
import { observePreview } from '../apps/desktop/dist/previewFeedback.js';

async function serve(body) {
  const server = createServer((req, res) =>
    res
      .writeHead(req.url.startsWith('/abort') ? 204 : req.url.startsWith('/failed') ? 503 : 200, {
        'Content-Type': 'text/html',
      })
      .end(body),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

async function test() {
  const origin = await serve(`<input id="title" placeholder="Name"><button>Go</button><output></output>
  <div id="nested"><span>Other controls</span><button>Other</button></div>
  <script>
    let value;
    document.querySelector('input').oninput=e=>value=e.target.value;
    document.querySelector('button').onclick=()=>setTimeout(()=>{
      const out=document.querySelector('output');
      out.id='finished';
      out.textContent=value;
    },50);
  </script>`);
  const shell = await serve(
    `<div style="position:fixed;inset:0;z-index:-1">Behind preview</div><div>Outside preview</div><div style="width:360px;height:220px;border-radius:9px;overflow:hidden"><iframe data-testid="dev-frame" sandbox="allow-forms allow-same-origin allow-scripts" src="${origin}" style="width:360px;height:220px;border:0"></iframe></div>`,
  );
  const win = new BrowserWindow({
    show: false,
    webPreferences: { backgroundThrottling: false, partition: 'preview-test' },
  });
  const wc = win.webContents;
  observePreview(wc);
  await win.loadURL(shell);
  const run = (input, origins = [origin]) =>
    drivePreview(
      wc,
      { type: 'preview', id: '1', origins, input, expires: Date.now() + 5000 },
      new AbortController().signal,
    );
  await assert.rejects(run({}, [shell]), /this checkout/i);
  await run({});
  await wc.executeJavaScript('document.body.firstChild.style.pointerEvents="none"');
  await wc.executeJavaScript(`
    const frame=document.querySelector('iframe');
    window.progress=[];
    frame.addEventListener('dev-preview-progress',e=>window.progress.push(e.detail));
    frame.dataset.phase='loading';

  `);
  await assert.rejects(run({}, [origin, shell]), /still loading/);
  await wc.executeJavaScript("frame.dataset.phase='ready'");
  const page = await run({});
  assert.equal(await wc.executeJavaScript("document.querySelector('iframe').dataset.phase"), 'ready');
  assert.equal(await wc.executeJavaScript('document.body.firstChild.style.pointerEvents'), 'none');
  assert.equal(page.controls.find((c) => c.label === 'Name').selector, '#title');
  assert.equal(page.controls.find((c) => c.label === 'Other').selector, '#nested > button:nth-child(2)');
  const selector = page.controls.find((c) => c.label === 'Go').selector;
  const text = 'Hello "world" (`); //';
  const after = await run({
    steps: [
      { action: 'type', selector: '#title', text },
      { action: 'click', selector },
      { action: 'wait', selector: '#finished' },
    ],
    screenshot: true,
  });
  assert(after.text.includes(text));
  const progress = await wc.executeJavaScript('window.progress');
  assert(progress.some((p) => p.action === 'click' && p.index === 2 && p.total === 3));
  assert(progress.some((p) => p.action === 'capture'));
  assert(!JSON.stringify(progress).includes(text));
  assert.equal(await wc.executeJavaScript("document.querySelectorAll('.pv-target').length"), 0);
  assert(!after.text.includes('Outside preview'));
  // Clipping the fractional edge inward can remove a DIP at non-integer scales.
  const checkAspect = (jpeg) => {
    const image = nativeImage.createFromBuffer(Buffer.from(jpeg, 'base64'));
    assert(Math.abs(image.getAspectRatio() - 360 / 220) < 0.02);
  };
  checkAspect(after.jpeg);
  const capture = wc.capturePage;
  wc.capturePage = () => capture.call(wc, { x: 0, y: 0, width: 100, height: 100 });
  await assert.rejects(run({ screenshot: true }), /capture size.*actions may have completed.*without steps/i);
  wc.capturePage = capture;
  await wc.executeJavaScript(
    'document.body.insertAdjacentHTML("beforeend",\'<div style="position:fixed;left:40px;top:80px;pointer-events:none">secret</div>\')',
  );
  await assert.rejects(run({ screenshot: true }), /covered/i);
  await wc.executeJavaScript('document.body.lastChild.style.pointerEvents="auto"');
  await assert.rejects(run({}), /covered/i);
  await wc.executeJavaScript('document.body.lastChild.remove()');
  await wc.executeJavaScript('document.querySelector("iframe").style.transform="translateX(-100px)"');
  await assert.rejects(run({}), /clipped/i);
  await wc.executeJavaScript('document.querySelector("iframe").style.transform=""');
  wc.setZoomFactor(1.25);
  const zoomed = await run({ screenshot: true });
  checkAspect(zoomed.jpeg);
  // A takeover while waiting must prevent the pending click.
  const controller = new AbortController();
  const stopped = drivePreview(
    wc,
    {
      type: 'preview',
      id: 'cancel',
      origins: [origin],
      expires: Date.now() + 5000,
      input: {
        steps: [
          { action: 'wait', selector: '#not-present' },
          { action: 'click', selector },
        ],
      },
    },
    controller.signal,
  );
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(stopped, /abort|cancel/i);
  await wc.executeJavaScript(`
    window.documents=[];
    frame.addEventListener('dev-preview-document',e=>documents.push(e.detail));
    frame.addEventListener('load',()=>documents.push({phase:'load'}));
    frame.src='${origin}/abort';
  `);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const aborted = await wc.executeJavaScript('window.documents');
  assert.equal(aborted.at(-1)?.phase, 'ready', JSON.stringify(aborted));
  await wc.executeJavaScript(`
    window.documents=[];
    frame.src='${origin}/failed?private=secret';
  `);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const signals = await wc.executeJavaScript('window.documents');
  assert(
    signals.some((s) => s.phase === 'failed' && s.status === 503),
    JSON.stringify(signals),
  );
  assert(!JSON.stringify(signals).includes('secret'));
  // No active React listener consumed this hidden document.
  assert.equal(await wc.executeJavaScript('frame.pendingDocument?.status'), 503);
  const pending = run({
    steps: [
      { action: 'wait', selector: '#never' },
      { action: 'click', selector },
    ],
  });
  setTimeout(() => wc.executeJavaScript('document.querySelector("iframe").remove()'), 150);
  await assert.rejects(pending, /preview/i);
  await assert.rejects(
    drivePreview(
      wc,
      { type: 'preview', id: '2', origins: [origin], input: {}, expires: Date.now() + 500 },
      new AbortController().signal,
    ),
    /Open Preview/,
  );
  win.destroy();
  console.log('Dev server preview passed');
}

app
  .whenReady()
  .then(test)
  .then(
    () => app.exit(0),
    (e) => {
      console.error(e);
      app.exit(1);
    },
  );
