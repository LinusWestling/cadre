// npm run build && npx electron scripts/test-panes.mjs
//
// Opens the built app with mock agents and reads every frame Chromium paints. The wallpaper is painted magenta and
// the panes black glass. Agent also runs with blur over striped wallpaper. Bright magenta where a pane stands both
// before and after an action is the wallpaper showing through. Pass the URL of a running `npm run qa:serve` to use
// that instead of a server of its own.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';

const [WIDTH, HEIGHT, STEP] = [1280, 800, 4];
/** Share of the window. The gutter that travels with a sidebar being resized is under 1%. */
const LIMIT = 0.02;
const PAINT = `html[data-skin][data-theme]{--page:#f0f!important;--bg:#f0f!important;--skin-wallpaper:#f0f!important;
  --glass:#000000d9!important;--pop-solid:#000!important;--pop:#000!important;--skin-filter:none!important;
  --skin-pattern:none!important;--paper:#000!important}`;
// On glass, a missing blur shows the sharp wallpaper even when the pane colour stays put.
// Alternating complementary stripes blur to grey. The unfiltered magenta still clears the pixel threshold.
const GLASS = `html[data-skin][data-theme] .win.app{--bg:repeating-linear-gradient(90deg,#f0f 0 8px,#0f0 8px 16px)!important;
  --skin-filter:blur(13px) saturate(140%)!important}`;
/** Between two greens of the mark that tells a new frame from an old one. */
const SHADE = 50;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Surfaces a screen drew itself, and boxes around a pane that are not pinned: either could fade or move. */
const LOOSE = `[...document.querySelectorAll('.body .panel,.body .pane')].flatMap(pane=>{
  if(!pane.matches('.pane'))return[pane.className];
  const loose=[];for(let e=pane.parentElement;e&&!e.matches('.body');e=e.parentElement)if(!e.matches('.panes'))loose.push(e.className||e.tagName);
  return loose})`;

/* ---------------- finding things on the page (source for executeJavaScript) ---------------- */

/** A value as a JavaScript literal. JSON leaves alone what can end a script or, in older engines, a line. */
const literal = (value) =>
  JSON.stringify(value).replace(
    /[<>/\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
const css = (selector) => `document.querySelector(${literal(selector)})`;
const id = (name) => css(`[data-testid="${name}"]`);
const label = (name) => css(`[aria-label="${name}"]`);
const tab = (n) => css(`.top .tabs>button:nth-of-type(${n + 1})`);
const text = (selector, start) =>
  `[...document.querySelectorAll(${literal(selector)})].find(e=>e.offsetWidth&&e.textContent.trim().startsWith(${literal(start)}))`;
/** The document on screen, not one still loading behind it. */
const viewer = (kind) => css(`[data-testid=preview-viewer][data-kind=${kind}]:not([data-incoming])`);
const shown = (find) => `!!${find}?.offsetWidth`;

/** How well this computer kept up: frames painted, over the time watched. */
let painted = 0;
let watched = 0;

/** One hidden window of the app: a pointer, and a check of every frame it paints. */
async function openWindow(url, results, preload) {
  const win = new BrowserWindow({
    show: false,
    width: WIDTH,
    height: HEIGHT,
    webPreferences: {
      partition: crypto.randomUUID(),
      offscreen: true,
      backgroundThrottling: false,
      ...(preload ? { preload } : {}),
    },
  });
  const wc = win.webContents;
  wc.setFrameRate(60);
  /** How magenta each sampled pixel is, for the frames painted since the last reset. */
  let frames = [];
  let latest;
  /** The shade of the corner mark: the last one asked for, and the one in the latest frame. */
  let shade = 0;
  let mark = 0;
  wc.on('paint', (_event, _dirty, image) => {
    const { width, height } = image.getSize();
    const px = image.toBitmap();
    const row = Math.round((STEP * width) / WIDTH);
    latest = new Uint8Array(Math.ceil(width / row) * Math.ceil(height / row));
    let n = 0;
    for (let y = 0; y < height; y += row)
      for (let x = 0; x < width; x += row) {
        const i = (y * width + x) * 4;
        latest[n++] = Math.max(0, Math.min(px[i], px[i + 2]) - px[i + 1]);
      }
    frames.push(latest);
    const corner = Math.round((8 * width) / WIDTH) * (width + 1) * 4;
    mark = Math.round(px[corner + 1] / SHADE);
  });

  const js = (code) => wc.executeJavaScript(code, true);
  const until = async (code, what = code) => {
    for (let i = 0; i < 160; i++) {
      const value = await js(`(v=>v instanceof Node||v)(${code})`);
      if (value) return value;
      await sleep(50);
    }
    const screen = (await js('document.body.innerText')).slice(0, 1500);
    throw new Error(`timed out: ${what}\n--- on screen ---\n${screen}`);
  };
  /** A real pointer click: content unfolds from its origin only when the pointer opened it. */
  const click = async (find) => {
    const at = await until(
      `(()=>{const el=${find};if(!el)return;el.scrollIntoView({block:'nearest'});const r=el.getBoundingClientRect();
        return r.width&&{x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`,
      find,
    );
    wc.sendInputEvent({ type: 'mouseMove', ...at });
    wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...at });
    wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...at });
  };
  /**
   * Until a frame shows the page as it is now: one with the corner mark in a new shade of green, which never counts as
   * magenta. A computer without a GPU can need longer than any fixed wait.
   */
  const settled = async () => {
    shade = (shade % 5) + 1;
    await js(`(()=>{let mark=document.getElementById('painted');
      if(!mark){mark=document.createElement('i');mark.id='painted';document.documentElement.append(mark);
        mark.style.cssText='position:fixed;left:0;top:0;width:16px;height:16px;z-index:2147483647;pointer-events:none'}
      mark.style.background='rgb(0,${shade * SHADE},0)'})();0`);
    for (let i = 0; i < 200 && mark !== shade; i++) await sleep(50);
    assert.equal(mark, shade, 'the window stopped painting');
  };
  /** The worst share of the window that showed wallpaper in place of a pane while `act` played out. */
  const exposed = async (act, done) => {
    await sleep(200);
    await settled();
    const before = latest;
    assert(before, 'the window has painted nothing yet');
    frames = [];
    const since = Date.now();
    await act();
    if (done) await until(done);
    await sleep(600);
    await settled();
    const after = latest;
    painted += frames.length;
    watched += Date.now() - since;
    return Math.max(
      0,
      ...frames.map((frame) => {
        let bare = 0;
        for (let i = 0; i < frame.length; i++) if (frame[i] > Math.max(before[i], after[i]) + 24) bare++;
        return bare / frame.length;
      }),
    );
  };
  /** What the check sees when wallpaper really shows, from `on` until `off`. */
  const flash = (on, off) =>
    exposed(async () => {
      await js(`${on};0`);
      await sleep(200);
      await settled();
      await js(`${off};0`);
    });
  const watch = async (name, act, done) => {
    const worst = await exposed(typeof act === 'string' ? () => click(act) : act, done);
    results.push({ name, worst });
    assert.deepEqual(await js(LOOSE), [], `${name}: use Pane and Panes from design/Pane.tsx`);
    console.log(`${worst > LIMIT ? 'LEAK' : 'ok  '} ${(worst * 100).toFixed(1).padStart(5)}%  ${name}`);
  };

  await win.loadURL('about:blank');
  wc.debugger.attach('1.3');
  if (preload) {
    // Hold the mock handshake and mark the wallpaper before the first workspace exists.
    await wc.debugger.sendCommand('Page.enable');
    await wc.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
      source: `
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function(data) {
        if (JSON.parse(data).type !== 'hello') return send.call(this,data);
        WebSocket.prototype.send = send;
        window.welcome = () => send.call(this,data);
      };
      const observer = new MutationObserver(() => {
        if (!document.documentElement) return;
        document.documentElement.style.setProperty('--bg','#f0f','important');
        observer.disconnect();
      });
      observer.observe(document,{childList:true});
    `,
    });
  }
  await win.loadURL(url);
  if (preload) {
    await until("!!window.welcome && !!document.querySelector('.win')");
    await settled();
    assert.equal(
      await js("getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()"),
      '#f0f',
    );
    assert(
      !frames.some((frame) => frame.filter((value) => value > 220).length > frame.length * 0.01),
      'wallpaper exposed at startup',
    );
    await js('document.documentElement.style.removeProperty("--bg"); window.welcome()');
  }
  // CI computers ask for reduced motion, which would leave nothing to check.
  await wc.debugger.sendCommand('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
  });
  await wc.insertCSS(PAINT);
  // A fresh run still shows onboarding.
  const setup = css('[data-step="agent"] [data-testid="ob-continue"]');
  const sharing = id('ob-sharing-next');
  const first = [
    css('.top .tabs'),
    shown(setup),
    shown(sharing),
    shown(id('ob-start')),
    shown(id('onboarding-project')),
  ].join('||');
  await until(first);
  if (await js(shown(id('ob-start')))) await click(id('ob-start'));
  if (await js(shown(id('onboarding-project')))) {
    await click(css('[data-testid="onboarding-project"] [data-testid="ob-found"]'));
    await click(css('[data-testid="onboarding-project"] [data-testid="ob-continue"]'));
    await until(shown(setup));
  }
  if (await js(shown(setup))) {
    await click(setup);
    await until(`${shown(sharing)}||${css('.top .tabs')}`);
  }
  if (await js(shown(sharing))) {
    await click(sharing);
    await until(id('workspace-entrance'));
    const pinned = await js(`new Promise(resolve => {
      const current = () => [...document.querySelectorAll('.body .pane')];
      const initial = current();
      const checkFrame = () => {
        if (initial.some((pane, index) => current()[index] !== pane || getComputedStyle(pane).opacity !== '1'))
          return resolve(false);
        if (!${id('workspace-entrance')}) return resolve(true);
        requestAnimationFrame(checkFrame);
      };
      checkFrame();
    })`);
    assert.equal(pinned, true, 'the entrance leaves the workspace panes mounted and opaque');
  }
  await until(css('.top .tabs'));
  if (preload) {
    assert.equal(
      await js('window.desktopBridge.getSavedCrashChoice()'),
      true,
      'Sharing saved the crash choice',
    );
    assert.equal(await js(shown(id('crash-report-prompt'))), false, 'no second crash question after setup');
  }
  assert.equal(await js("matchMedia('(prefers-reduced-motion: reduce)').matches"), false);
  return {
    close: () => win.destroy(),
    js,
    until,
    click,
    settled,
    flash,
    watch,
    glass: async () => {
      const key = await wc.insertCSS(GLASS);
      return () => wc.removeInsertedCSS(key);
    },
    type: (value) => wc.insertText(value),
  };
}

/* ---------------- the flows, one window each ---------------- */

async function documents({ fresh, freeze, js, until, click, watch, type, glass, flash }) {
  // Pixel sampling can miss a glass layer being destroyed and recreated between paints.
  const draft = id('agent-tab');
  const link = text('[data-testid=chat] :is(a,button)', 'Open the note');
  await until(shown(draft));
  const restore = await glass();
  await js(`window.agentSurface=${draft}.closest('.pane');0`);
  const agent = async (name, action, target) => {
    await watch(name, action, shown(target));
    assert(
      await js(`window.agentSurface && ${target}.closest('.pane')===window.agentSurface`),
      `${name}: Agent replaced its pane`,
    );
  };
  // Check that even a momentary loss of just the blur is visible to the test.
  const sharp = await flash(
    `window.agentSurface.style.setProperty('--skin-filter','none')`,
    `window.agentSurface.style.removeProperty('--skin-filter')`,
  );
  assert(sharp > LIMIT, `the check misses unfiltered wallpaper: it saw ${sharp}`);

  await click(css('[data-testid=composer] textarea'));
  await sleep(200);
  // Replace the onboarding question so the chat has the expected title.
  await js(`${css('[data-testid=composer] textarea')}.select()`);
  await type('Write a tide note #scenario:preview-link');
  // Simulate a slow PNG read. Neither the button nor Enter may send a partial draft.
  await js(`(()=>{
    const read=FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL=function(blob){
      FileReader.prototype.readAsDataURL=read;
      window.finishRead=()=>read.call(this,blob);
    };
    const input=document.querySelector('[data-testid=composer] input[type=file]');
    const dt=new DataTransfer();
    const png=atob(document.createElement('canvas').toDataURL().split(',')[1]);
    dt.items.add(new File([Uint8Array.from(png,c=>c.charCodeAt(0))],'test.png',{type:'image/png'}));
    input.files=dt.files;
    input.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await until(shown(id('image-progress')));
  assert(await js(`${id('send')}.disabled`));
  await js(
    `document.querySelector('[data-testid=composer] textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));window.finishRead()`,
  );
  await until(`${shown(id('attachments'))} && !${id('send')}.disabled`);
  assert.equal(
    await js(`${css('[data-testid=composer] textarea')}.value`),
    'Write a tide note #scenario:preview-link',
  );
  await click(label('Remove image'));
  await agent(
    'First send → chat',
    async () => {
      if (freeze) freeze(1100);
      await click(id('send'));
      if (freeze) {
        await until(`${id('attach')}?.disabled`);
        await js(`(()=>{
          const dt=new DataTransfer();
          dt.items.add(new File(['x'],'late.png',{type:'image/png'}));
          ${id('composer')}.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt}));
        })()`);
        await until("document.querySelector('.ag-attach-err')?.textContent.includes('Image not attached')");
      }
      let handledTrust = false;
      for (let i = 0; i < 80 && !(await js(`!!${link}`)); i++) {
        const trust = text('[data-testid=native-ask] button', 'Trust folder');
        if (await js(shown(trust))) {
          assert.equal(await js(`!!document.activeElement?.closest('[data-testid=native-ask]')`), false);
          assert(await js(shown(text('[data-testid=msg-queued] button', 'Remove message'))));
          assert.equal(await js(shown(css('[data-testid=composer] .stopb'))), false);
          await js(`${trust}.click()`);
          handledTrust = true;
        }
        await js(`${text('button', 'Allow')}?.click()`);
        await sleep(100);
      }
      if (fresh) assert(handledTrust, 'A fresh folder must require explicit trust');
    },
    link,
  );
  await agent(
    'A view tries to clear the glass',
    () =>
      js(`window.agentSurface.animate(
    [{backgroundColor:'transparent',backdropFilter:'none'},{}],300);0`),
    link,
  );
  const firstChat = await js(`${id('session-row')}.dataset.sessionId`);
  assert.equal(await js(`!!${id('native-view-toggle')}`), false, 'Claude chat has no terminal toggle');
  await click(id('usage-toggle'));
  await until(shown(id('usage-panel')));
  await click(label('Close usage'));
  await agent('Chat → new draft', id('repo-group-new'), draft);
  await click(css('[data-testid=agent-tab] textarea'));
  await type('Keep this draft');
  await agent('Draft → chat', id('session-row'), link);
  await agent('Chat → Automations', label('Automations'), css('.automations'));
  await agent('Automations → unsent draft', id('draft-row'), draft);
  assert.equal(await js(`${draft}.querySelector('textarea').value`), 'Keep this draft');
  await click(css('[data-testid=agent-tab] textarea'));
  await type(' #scenario:chat');
  await agent('Second send → chat', id('send'), text('[data-testid=chat] p', 'Got it.'));
  const otherChat = css('[data-testid=session-row][aria-selected=false]');
  await agent('Chat → another chat', otherChat, link);
  await agent(
    'Switch chats and immediately return',
    async () => {
      await click(otherChat);
      await until(`!${shown(link)}`);
      // By ID: the row just clicked can still count as the other one.
      await click(css(`[data-session-id="${firstChat}"]`));
    },
    link,
  );
  await watch('Chat link → document, first visit', link, shown(viewer('markdown')));
  await agent('Preview → open chat', tab(0), link);
  await restore();
  await watch('Chat link → document, again', link, shown(viewer('markdown')));
  await watch('Preview: show files', label('Show files'));
  await click(id('nav-files'));
  await sleep(200);
  await js(`${text('button', 'Expand all')}?.click()`);
  await sleep(200);
  const files = {
    'tide-notes.md': 'markdown',
    'index.html': 'html',
    'tide-theory.pdf': 'pdf',
    'harbor.jpg': 'image',
    'stations.csv': 'csv',
    'tide-tables.xlsx': 'office',
    'high-tide.wav': 'audio',
  };
  for (const [file, kind] of Object.entries(files))
    await watch(`Preview: file tree → ${file}`, text('[data-tree-kind=file]', file), shown(viewer(kind)));
  // A busy computer: the document on screen stays while the app waits for an answer.
  if (freeze)
    await watch(
      'Preview: file tree, backend frozen for 1.5 s',
      async () => {
        freeze(1500);
        await click(text('[data-tree-kind=file]', 'harbor.jpg'));
      },
      shown(viewer('image')),
    );
  const burst = async () => {
    for (const file of ['tide-notes.md', 'tide-theory.pdf', 'harbor.jpg'])
      await click(text('[data-tree-kind=file]', file));
  };
  await watch('Preview: three files in quick succession', burst, shown(viewer('image')));
  await watch('Preview: Files → Outputs', id('nav-outputs'), shown(id('preview-outputs')));
  await watch('Preview: output card → document', id('output-card'), shown(viewer('markdown')));
  await watch('Preview: back to outputs', label('Back to outputs'), shown(id('preview-outputs')));
  await watch('Preview: Outputs → Dev server', id('nav-dev'), shown(id('preview-dev')));
  await watch('Preview: Dev server → Outputs', id('nav-outputs'), shown(id('preview-outputs')));
  await watch('Preview: hide the sidebar', label('Hide sidebar'));
  await watch('Preview: show the sidebar', label('Show sidebar'));
}

async function workspaces({ until, settled, click, watch }) {
  for (const visit of ['first visit', 'again'])
    for (const [from, to, n] of [
      ['Agent', 'Code review', 1],
      ['Code review', 'Preview', 2],
      ['Preview', 'Agent', 0],
    ])
      await watch(`${from} → ${to}, ${visit}`, tab(n));
  await click(css('.me-btn'));
  // The menu moves while it opens. A click aimed at where the item was misses it.
  await until(shown(id('open-settings')));
  await settled();
  await watch('Open Settings', id('open-settings'), shown(id('settings-page')));
  await watch('Close Settings', label('Close settings'));
}

async function review({ js, click, flash, until, watch, glass }) {
  await click(tab(1));
  await watch('Code review: Commits', id('tab-commits'), shown(id('log-view')));
  await watch('Code review: Files', id('tab-files'));
  await watch('Code review: Changes', id('tab-changes'));
  await watch('Code review: hide the sidebar', label('Hide review sidebar'));
  await watch('Code review: show the sidebar', label('Show review sidebar'));
  // Fail just the first launch, before spawning. Reopening must retry without a manual New shell click.
  await js(`(()=>{
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function(data) {
      const msg=JSON.parse(data);
      if(msg.method!=='terminal.open')return send.call(this,data);
      WebSocket.prototype.send=send;
      msg.params.cwd='/proc/invalid-setup-checkout';
      return send.call(this,JSON.stringify(msg));
    };
  })()`);
  await click(id('terminal-button'));
  await until(
    "document.querySelector('.term-drawer .empty') && !document.querySelector('.term-drawer').innerText.includes('Starting a shell')",
  );
  await click(id('terminal-button'));
  await until("!document.querySelector('.term-drawer')");
  await watch('Open the terminal', id('terminal-button'));
  await until(css('.term-drawer [role=tab]'));
  const failure = await js(`(async () => {
    const detail = { command: ['/usr/bin/true'], cwd: '/proc/invalid-setup-checkout',
      title: 'Setup test', reveal: true };
    window.dispatchEvent(new CustomEvent('app:terminal-run', { detail }));
    return detail.result?.then(() => null, (error) => error.message);
  })()`);
  assert(failure, 'the test command must fail before spawning');
  await until(`document.querySelector('.term-drawer').innerText.includes(${literal(failure)})`);
  await click(css('.term-drawer [role=tab]'));
  await until(`!document.querySelector('.term-drawer').innerText.includes(${literal(failure)})`);
  // Use the same striped-glass check as chat. Both the terminal and review replace their text here.
  const restore = await glass();
  await js("window.drawerBeforeSwitch=document.querySelector('.term-drawer');0");
  const project = css('[data-testid=repo-switcher] button.it:not(.on):has([data-testid=repo-status])');
  const old = await js(`${id('repo-pill')}.innerText`);
  await watch(
    'Switch projects with the terminal open',
    async () => {
      await click(id('repo-pill'));
      await until(project);
      await click(project);
    },
    `${id('repo-pill')}.innerText!==${literal(old)} && document.querySelector('.term-drawer [role=tab][aria-selected=true]')`,
  );
  assert(
    await js("window.drawerBeforeSwitch===document.querySelector('.term-drawer')"),
    'terminal pane remounted',
  );
  await restore();
  await watch('Close the terminal', id('terminal-button'));
  const animate = (selector, frames) => () =>
    js(`document.querySelectorAll(${literal(selector)}).forEach(e=>e.animate(${literal(frames)},300));0`);
  for (const [what, from] of [
    ['fades', { opacity: 0 }],
    ['clips', { clipPath: 'inset(45%)' }],
    ['moves', { transform: 'translateX(400px)' }],
  ])
    await watch(`A screen that ${what} its panes`, animate('.pane,.panes', [from, {}]));
  // Without this a check that sees nothing would pass.
  const visibility = (value) =>
    `document.querySelectorAll('.pane').forEach(e=>{e.style.visibility=${literal(value)}})`;
  const seen = await flash(visibility('hidden'), visibility(''));
  assert(seen > 0.5, `the check misses a bare wallpaper: it saw ${seen}`);
}

/* ---------------- run ---------------- */

function serve(out) {
  const child = spawn('node', ['scripts/qa-serve.mjs', '--no-build', '--out', out], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const url = new Promise((resolve, reject) => {
    let log = '';
    child.stdout.on('data', (data) => {
      log += data;
      const found = /URL: +(http:\S+)/.exec(log);
      if (found) resolve(found[1]);
    });
    child.once('exit', (code) => reject(new Error(`qa:serve exited with ${code}`)));
  });
  const freeze = (ms) => {
    const daemon = Number.parseInt(
      execFileSync('pgrep', ['-P', String(child.pid)], { encoding: 'utf8' }),
      10,
    );
    process.kill(daemon, 'SIGSTOP');
    setTimeout(() => process.kill(daemon, 'SIGCONT'), ms);
  };
  return { child, url, freeze };
}

async function test() {
  let url = process.argv.find((a) => a.startsWith('http://127.0.0.1:'));
  const out = url ? undefined : mkdtempSync(path.join(tmpdir(), 'panes-'));
  const server = out ? serve(path.join(out, 'seed')) : undefined;
  try {
    url ??= await server.url;
    const results = [];
    const freeze = server?.freeze;
    const flows = [documents, workspaces, review];
    const consent = out ? path.join(out, 'consent.cjs') : undefined;
    if (consent) {
      writeFileSync(
        consent,
        `let saved;
        require('electron').contextBridge.exposeInMainWorld('desktopBridge', {
          readAppearance: () => JSON.stringify({skin:'liquid',theme:'dark'}),
          crashReportChoice: null,
          saveCrashReportChoice: async (choice) => { saved = choice; },
          getSavedCrashChoice: () => saved,
        });
      `,
      );
    }
    const first = await openWindow(url, results, consent);
    if (process.env.CI) {
      // Shared runners draw without a GPU: side by side, the windows paint too few frames to see a leak.
      await documents({ ...first, freeze, fresh: !!server });
      first.close();
      for (const flow of flows.slice(1)) {
        const window = await openWindow(url, results);
        await flow({ ...window, freeze });
        window.close();
      }
    } else {
      const windows = [first];
      for (const _ of flows.slice(1)) windows.push(await openWindow(url, results));
      await Promise.all(flows.map((flow, i) => flow({ ...windows[i], freeze, fresh: !!server })));
    }
    console.log(`${Math.round(painted / (watched / 1000))} frames a second`);
    const leaks = results.filter((r) => r.worst > LIMIT).map((r) => r.name);
    assert.deepEqual(leaks, [], 'the wallpaper showed through a pane');
    console.log(`${results.length} flows, no wallpaper through a pane`);
  } finally {
    if (server) {
      const gone = new Promise((resolve) => server.child.once('exit', resolve));
      server.child.kill('SIGTERM');
      await gone;
      rmSync(out, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
}

// Closing one flow's window must not end the run, and with it the verdict.
app.on('window-all-closed', () => {});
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
