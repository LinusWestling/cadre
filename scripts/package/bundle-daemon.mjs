/**
 * Bundles the daemon into ONE ESM file for the packaged app (no npm workspaces at runtime).
 * `ws`, `zod` and the shared package are inlined. Not shipped: packages/mock-agent (nothing imports it).
 * External: node builtins, `electron`, and the native `node-pty` (W3 adds it; it must be unpacked
 * next to daemon.mjs as `node_modules/node-pty` with its `.node` files, see electron-builder asarUnpack).
 *
 *   node scripts/package/bundle-daemon.mjs [--out <file>]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';

const root = fileURLToPath(new URL('../../', import.meta.url));

export const EXTERNAL = ['electron', 'node-pty'];

/**
 * @param {{ outFile?: string, sharedEntry?: string, daemonEntry?: string, write?: boolean, minify?: boolean, sourceMapsDir?: string }} [opts]
 *   `sharedEntry` lets tests alias `@aieditor/shared` to a copy whose app.ts has another APP_NAME.
 * @returns {Promise<string>} the bundled code
 */
export async function bundleDaemon({
  outFile = path.join(root, 'apps/desktop/build/daemon/daemon.mjs'),
  sharedEntry = path.join(root, 'packages/shared/src/index.ts'),
  daemonEntry = path.join(root, 'packages/daemon/src/main.ts'),
  write = true,
  minify = false,
  sourceMapsDir,
} = {}) {
  const build = await rolldown({
    input: daemonEntry,
    platform: 'node',
    external: [...EXTERNAL, /^node:/],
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
  if (chunk?.type !== 'chunk') throw new Error('daemon bundle produced no chunk');
  if (write) {
    mkdirSync(path.dirname(outFile), { recursive: true });
    writeFileSync(outFile, chunk.code);
    // The hub launches agents' MCP connection as `<node> shim.mjs hub-shim …` (SHIM_PATH: next to the daemon
    // file, same extension). One bundle would start the whole daemon, so the shim is its own small file.
    const shim = await bundleChildEntry('hub/shim.ts', minify);
    writeFileSync(path.join(path.dirname(outFile), 'shim.mjs'), shim);
    const supervisor = await bundleChildEntry('remote/serve-supervisor.ts', minify);
    writeFileSync(path.join(path.dirname(outFile), 'serve-supervisor.mjs'), supervisor);
  }
  if (sourceMapsDir && chunk.map) {
    mkdirSync(sourceMapsDir, { recursive: true });
    writeFileSync(path.join(sourceMapsDir, 'daemon.mjs'), chunk.code);
    writeFileSync(path.join(sourceMapsDir, 'daemon.mjs.map'), chunk.map.toString());
  }
  return chunk.code;
}

/** Child process entry points ship as standalone files beside the daemon. */
async function bundleChildEntry(entry, minify) {
  const build = await rolldown({
    input: path.join(root, 'packages/daemon/src/modules', entry),
    platform: 'node',
    external: [/^node:/],
    logLevel: 'warn',
  });
  const { output } = await build.generate({ format: 'esm', sourcemap: false, codeSplitting: false, minify });
  await build.close();
  const chunk = output.find((o) => o.type === 'chunk');
  if (chunk?.type !== 'chunk') throw new Error(`${entry} bundle produced no chunk`);
  return chunk.code;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--out');
  const outFile = i > 0 ? path.resolve(/** @type {string} */ (process.argv[i + 1])) : undefined;
  const code = await bundleDaemon({ outFile });
  console.log(`daemon bundled (${(code.length / 1024).toFixed(0)} KiB)`);
}
