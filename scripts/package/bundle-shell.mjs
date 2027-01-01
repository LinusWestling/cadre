/**
 * Bundles the Electron main process into one ESM file and copies the sandboxed CommonJS preload
 * next to it. `electron` and `electron-updater` stay external (electron-builder ships the latter
 * as a production dependency); `@aieditor/shared` is inlined.
 * Needs `tsc` output for the preload: run `npm run build -w apps/desktop` first (package.mjs does).
 */
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';

const root = fileURLToPath(new URL('../../', import.meta.url));
const desktop = path.join(root, 'apps/desktop');

export async function bundleShell({
  outDir = path.join(desktop, 'build/app'),
  sharedEntry = path.join(root, 'packages/shared/src/index.ts'),
  mainEntry = path.join(desktop, 'src/main.ts'),
  preloadFile = path.join(desktop, 'dist/preload.cjs'),
  write = true,
  minify = false,
  sentryDsn,
  crashAssets = [],
  sourceMapsDir,
} = {}) {
  const build = await rolldown({
    input: mainEntry,
    platform: 'node',
    transform: {
      define: {
        __DESKTOP_SENTRY_DSN__: JSON.stringify(sentryDsn ?? ''),
        __DESKTOP_CRASH_ASSETS__: JSON.stringify(crashAssets),
      },
    },
    external: ['electron', 'electron-updater', /^node:/],
    resolve: {
      // Every shared import comes from source (`development` export condition), never from a possibly
      // missing or stale packages/shared/dist; `/version` follows `sharedEntry` like the main entry.
      alias: {
        '@aieditor/shared/version': path.join(path.dirname(sharedEntry), 'version.ts'),
        '@aieditor/shared': sharedEntry,
      },
      conditionNames: ['development', 'node', 'import', 'default'],
    },
    logLevel: 'warn',
  });
  const { output } = await build.generate({
    format: 'esm',
    sourcemap: sourceMapsDir ? 'hidden' : false,
    codeSplitting: false,
    minify,
  });
  await build.close();
  const chunk = output.find((o) => o.type === 'chunk');
  if (chunk?.type !== 'chunk') throw new Error('shell bundle produced no chunk');
  if (write) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(path.join(outDir, 'main.mjs'), chunk.code);
    copyFileSync(preloadFile, path.join(outDir, 'preload.cjs'));
  }
  if (sourceMapsDir && chunk.map) {
    mkdirSync(sourceMapsDir, { recursive: true });
    writeFileSync(path.join(sourceMapsDir, 'main.mjs'), chunk.code);
    writeFileSync(path.join(sourceMapsDir, 'main.mjs.map'), chunk.map.toString());
  }
  return chunk.code;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const code = await bundleShell();
  console.log(`shell bundled (${(code.length / 1024).toFixed(0)} KiB)`);
}
