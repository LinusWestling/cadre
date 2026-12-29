// npm run build -w @aieditor/desktop && npx electron scripts/test-dev-preview.mjs
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { app, BrowserWindow, nativeImage } from 'electron';
import { drivePreview } from '../apps/desktop/dist/preview.js';

async function serve(body) {
  const server = createServer((_req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(body));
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
    `<div>Outside preview</div><div style="width:360px;height:220px;border-radius:9px;overflow:hidden"><iframe data-testid="dev-frame" sandbox="allow-forms allow-same-origin allow-scripts" src="${origin}" style="width:360px;height:220px;border:0"></iframe></div>`,
  );
  const win = new BrowserWindow({
    show: false,
    webPreferences: { backgroundThrottling: false, partition: 'preview-test' },
  });
  const wc = win.webContents;
  await win.loadURL(shell);
  const run = (input, origins = [origin]) =>
    drivePreview(
      wc,
      { type: 'preview', id: '1', origins, input, expires: Date.now() + 5000 },
      new AbortController().signal,
    );
  await assert.rejects(run({}, [shell]), /preview/i);
  const page = await run({});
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
  assert(!after.text.includes('Outside preview'));
  assert.equal(
    nativeImage.createFromBuffer(Buffer.from(after.jpeg, 'base64')).getAspectRatio().toFixed(2),
    (360 / 220).toFixed(2),
  );
  await wc.executeJavaScript(
    'document.body.insertAdjacentHTML("beforeend",\'<div style="position:fixed;left:40px;top:80px;pointer-events:none">secret</div>\')',
  );
  await assert.rejects(run({ screenshot: true }), /preview/i);
  await wc.executeJavaScript('document.body.lastChild.remove()');
  wc.setZoomFactor(1.25);
  const zoomed = await run({ screenshot: true });
  assert.equal(
    nativeImage.createFromBuffer(Buffer.from(zoomed.jpeg, 'base64')).getAspectRatio().toFixed(2),
    (360 / 220).toFixed(2),
  );
  const pending = run({
    steps: [
      { action: 'wait', selector: '#never' },
      { action: 'click', selector },
    ],
  });
  setTimeout(() => wc.executeJavaScript('document.querySelector("iframe").remove()'), 150);
  await assert.rejects(pending, /preview/i);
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
