import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'vite';
import { expect, it } from 'vitest';

const chrome = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => p && existsSync(p));

// Mount the real hook, controls and portal with a disposable profile. No daemon or agent.
it.skipIf(!chrome)(
  'restores folds, dispatches the plus actions and opens a menu at the slash, up or down by the room below',
  async () => {
    if (!chrome) return;
    const dir = await mkdtemp(path.join(tmpdir(), 'sidebar-interactions-'));
    try {
      await build({
        configFile: false,
        resolve: {
          alias: [
            {
              find: /^(?:\.\.\/)+state\/app\.tsx$/,
              replacement: fileURLToPath(new URL('./support/workspaceApp.ts', import.meta.url)),
            },
          ],
        },
        logLevel: 'error',
        publicDir: false,
        define: { 'process.env.NODE_ENV': '"development"' },
        build: {
          outDir: dir,
          emptyOutDir: false,
          lib: {
            entry: fileURLToPath(new URL('./support/sidebar.tsx', import.meta.url)),
            name: 'SidebarTest',
            cssFileName: 'sidebar',
            formats: ['iife'],
            fileName: () => 'sidebar.js',
          },
        },
      });
      const page = path.join(dir, 'index.html');
      await writeFile(
        page,
        '<!doctype html><body class="win app" style="margin:0;height:600px;position:relative"><link rel="stylesheet" href="./sidebar.css"><div id="root"></div><script src="./sidebar.js"></script>',
      );
      const { stdout } = await promisify(execFile)(
        chrome,
        [
          '--headless',
          '--no-first-run',
          '--disable-background-networking',
          `--user-data-dir=${path.join(dir, 'profile')}`,
          '--virtual-time-budget=3000',
          '--dump-dom',
          pathToFileURL(page).href,
        ],
        { timeout: 15000 },
      );
      const result = JSON.parse(stdout.match(/<body[^>]*>(.*)<\/body>/s)?.[1] ?? '');
      expect(result.error).toBeUndefined();
      expect.soft(result.folds).toEqual([false, false, true]);
      expect.soft(result.events).toEqual(['new', [42, 72], result.below, result.below]);
      expect.soft(result.defaults).toEqual([false, false, false, true]);
      // The slash is 20px high, the menu gap is 6px, and the host ends at 600px.
      expect.soft(result.menus).toEqual([
        { top: `${60 + 20 + 6}px`, bottom: '' },
        { top: '', bottom: `${600 - 500 + 6}px` },
      ]);
      expect.soft(result.slashVisibility).toBe('hidden');
      expect.soft(result.slashFollowsResize).toBe(true);
      expect.soft(result.slashResizeStopped).toBe(true);
      expect.soft(result.removal).toEqual({
        steps: [
          { left: ['b', 'c'], focus: 'b', errors: 0 },
          { left: ['b', 'c'], focus: 'b', errors: 1 },
          { left: ['b'], focus: 'add', errors: 1 },
        ],
        opened: [],
      });
    } finally {
      await rm(dir, { recursive: true, maxRetries: 3 });
    }
  },
);
