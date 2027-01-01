import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'vite';
import { expect, it } from 'vitest';
import { tempDir } from '../packages/daemon/test/support/tmp.ts';

const chrome = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((path) => path && existsSync(path));

// The Linux CI job must actually exercise the browser assertions.
const required = process.env.GITHUB_ACTIONS === 'true' && process.platform === 'linux';
it.skipIf(!chrome && !required)(
  'checks sidebar task navigation and automation editing',
  async () => {
    if (!chrome) throw Error('Set CHROME_BIN to run the workspace interaction checks');
    const dir = await tempDir('workspace-controls-');
    const entry = join(import.meta.dirname, '../packages/ui/test/support/workspaceControls.tsx');
    await build({
      configFile: false,
      resolve: {
        alias: [
          {
            find: /^(?:\.\.\/)+state\/app\.tsx$/,
            replacement: join(import.meta.dirname, '../packages/ui/test/support/workspaceApp.ts'),
          },
        ],
      },

      logLevel: 'error',
      define: { 'process.env.NODE_ENV': '"development"' },
      build: {
        outDir: dir,
        emptyOutDir: false,
        lib: {
          entry,
          name: 'WorkspaceControls',
          cssFileName: 'controls',
          formats: ['iife'],
          fileName: () => 'controls.js',
        },
      },
    });
    const html = join(dir, 'index.html');
    await writeFile(
      html,
      '<!doctype html><link rel="stylesheet" href="controls.css"><main></main><script src="controls.js"></script>',
    );
    const { stdout } = await promisify(execFile)(
      chrome,
      [
        '--headless',
        '--disable-background-networking',
        '--no-first-run',
        `--user-data-dir=${await tempDir('controls-chrome-')}`,
        '--virtual-time-budget=6000',
        '--dump-dom',
        pathToFileURL(html).href,
      ],
      { timeout: 15000 },
    );
    expect(stdout).toContain('data-chat-copy="true"');
    // Names the steps that failed.
    expect(/data-tasks="([^"]*)"/.exec(stdout)?.[1]).toBe('true');
    for (const attr of ['centered', 'pill-size', 'scroll']) {
      expect.soft(stdout.match(new RegExp(`data-editor-${attr}="([^"]*)"`))?.[1], attr).toBe('true');
    }
    expect(stdout).toContain('data-picker="true"');
    expect(stdout).toContain('data-connect="true"');
    expect(stdout).toContain('data-saved="true"');
    expect(stdout).toContain('data-kept="true"');
    expect(stdout).toContain('data-dismiss="true"');
    expect(stdout).toContain('data-quick-look="true"');
  },
  30000,
);
