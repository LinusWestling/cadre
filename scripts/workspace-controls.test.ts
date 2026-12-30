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

it.skipIf(!chrome)(
  'keeps Plan filters inline, Board columns scrollable and automation access in sync',
  async () => {
    const dir = await tempDir('workspace-controls-');
    const entry = join(import.meta.dirname, '../packages/ui/test/support/workspaceControls.tsx');
    await build({
      configFile: false,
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
      chrome!,
      [
        '--headless',
        '--disable-background-networking',
        '--no-first-run',
        `--user-data-dir=${await tempDir('controls-chrome-')}`,
        '--virtual-time-budget=2000',
        '--dump-dom',
        pathToFileURL(html).href,
      ],
      { timeout: 15000 },
    );
    expect(stdout).toContain('data-board="true"');
    expect(stdout).toContain('data-access="true"');
    expect(stdout).toContain('data-filter="true"');
  },
  30000,
);
