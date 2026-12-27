import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { HTTP } from '@aieditor/shared';
import { expect, it, vi } from 'vitest';
import { OriginPolicy } from '../packages/daemon/src/server/auth.ts';
import { createHttpHandler } from '../packages/daemon/src/server/http.ts';
import { tempDir } from '../packages/daemon/test/support/tmp.ts';
import { showChatHtml } from '../packages/ui/src/domains/sessions/deviceHtml.ts';

const chrome = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => p && existsSync(p));

// Only a browser exercises the inherited CSP and the implicit navigation after a link handler runs.
// The macOS CI runner includes Chrome. Other local environments can point CHROME_BIN at Chromium.
it.skipIf(!chrome && !process.env.CI)(
  'keeps interactive HTML alive across link clicks in the isolated frame',
  async () => {
    if (!chrome) throw new Error('Set CHROME_BIN for the HTML preview test');
    const uiDir = await tempDir('preview-page-');
    const policy = new OriginPolicy();
    const server = createServer(createHttpHandler({ uiDir, policy, routes: [] }));
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    try {
      const { port } = server.address() as AddressInfo;
      policy.allowLoopback(port);
      const origin = `http://127.0.0.1:${port}`;
      vi.stubGlobal('location', { origin });
      const child = { srcdoc: '', getAttribute: () => 'allow-scripts' };
      const doc = { URL: origin + HTTP.chatHtmlFrame, querySelector: () => child };
      const html = `<head></head><body>
      <a href="#details">Details</a><button onclick="this.textContent='working'">Try</button>
      <div id="details"></div>
      <script>
        onload = () => {
          document.links[0].click();
          const first = location.hash;
          document.querySelector('base').href = 'about:srcdoc#intro';
          document.links[0].href = '#second';
          document.links[0].click();
          const a = document.createElement('a');
          document.body.append(a);
          a.innerHTML = '<span>Change tab</span>';
          let clicks = 0;
          a.onclick = () => { clicks++ };
          const results = ['page.html', 'https://example.invalid/', ''].map(href => {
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
          top.postMessage([first, location.hash, clicks, results, a.textContent, button.textContent, window.origin], '*');
        };
      </script>`;
      expect(showChatHtml({ contentDocument: doc } as unknown as HTMLIFrameElement, html)).toBe(true);
      await writeFile(
        path.join(uiDir, 'index.html'),
        '<!doctype html><body><script src="/test.js"></script>',
      );
      await writeFile(
        path.join(uiDir, 'test.js'),
        `
      const frame = document.createElement('iframe');
      frame.src = '${HTTP.chatHtmlFrame}';
      frame.onload = () => frame.contentDocument.querySelector('iframe').srcdoc = ${JSON.stringify(child.srcdoc)};
      onmessage = e => document.body.textContent = JSON.stringify(e.data);
      document.body.append(frame);
    `,
      );
      const { stdout } = await promisify(execFile)(
        chrome,
        [
          '--headless',
          '--no-first-run',
          '--disable-background-networking',
          `--user-data-dir=${await tempDir('preview-chrome-')}`,
          '--virtual-time-budget=2000',
          '--dump-dom',
          origin,
        ],
        { timeout: 15000 },
      );
      expect(stdout).toContain('["#details","#second",3,[false,false,false],"handled","working","null"]');
    } finally {
      vi.unstubAllGlobals();
      server.close();
    }
  },
);
