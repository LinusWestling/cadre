/**
 * Packaging entry (D19). One command per target; builds incrementally, bundles, then runs electron-builder
 * with the config generated from APP_NAME (apps/desktop/electron-builder.config.mjs). Output: apps/desktop/release/.
 *
 *   node scripts/package/package.mjs dir            unpacked app for this OS + CPU, unsigned (fast)
 *   node scripts/package/package.mjs mac            dmg + zip (signed/notarized only when the env has the secrets)
 *   node scripts/package/package.mjs win            NSIS installer (.exe, unsigned unless the env has a certificate)
 *   node scripts/package/package.mjs win-store [--store-release]   appx for the Microsoft Store (needs the Store identity env for --store-release)
 *   node scripts/package/package.mjs linux          AppImage
 * Extra flags after the target go to electron-builder (e.g. `mac --universal`).
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as app from '../../packages/shared/src/app.ts';
import { missingStoreEnv } from './builder-config.mjs';
import { bundleDaemon } from './bundle-daemon.mjs';
import { bundleShell } from './bundle-shell.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const desktop = path.join(root, 'apps/desktop');
const [target, ...rest] = process.argv.slice(2);
const storeRelease = rest.includes('--store-release');
const extra = rest.filter((a) => a !== '--store-release');

const TARGETS = {
  dir: () => [
    '--dir',
    process.platform === 'darwin' ? '--mac' : process.platform === 'win32' ? '--win' : '--linux',
    `--${process.arch}`,
  ],
  mac: () => ['--mac'],
  win: () => ['--win', 'nsis'],
  'win-store': () => ['--win', 'appx'],
  linux: () => ['--linux'],
};
if (!target || !(target in TARGETS)) {
  console.error(
    `usage: package.mjs <${Object.keys(TARGETS).join('|')}> [--store-release] [electron-builder flags]`,
  );
  process.exit(2);
}

if (target === 'win-store') {
  const missing = missingStoreEnv(app);
  if (missing.length) {
    const msg = `Windows Store identity not set: ${missing.join(', ')}. The package would carry placeholder values.`;
    if (storeRelease) {
      console.error(`refusing --store-release: ${msg}`);
      process.exit(1);
    }
    console.warn(`warning: ${msg} Fine for a local test package, never upload it.`);
  }
} else if (storeRelease) {
  console.error('--store-release only applies to the win-store target');
  process.exit(2);
}

/** @param {string} cmd @param {string[]} args @param {string} cwd @param {boolean} [shell] */
function run(cmd, args, cwd, shell = false, env = process.env) {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', env, shell });
  if (r.status !== 0) throw new Error(`${cmd} exited with status ${r.status ?? 1}`);
}

// The upload credential belongs only to the upload command.
const sentryToken = process.env.SENTRY_AUTH_TOKEN;
delete process.env.SENTRY_AUTH_TOKEN;

// `npm` is npm.cmd on Windows, which Node only spawns through a shell (EINVAL otherwise).
run('npm', ['run', 'build'], root, process.platform === 'win32'); // shared, daemon, ui, desktop: incremental (tsc) / vite
const version = process.env[app.envVar('BUILD_VERSION')] ?? '';
const dsn = /^\d+\.\d+\.\d+(?:-beta\.\d+)?$/.test(version)
  ? process.env[app.envVar('SENTRY_DSN')]
  : undefined;
const uiDir = path.join(root, 'packages/ui/dist');
const crashAssets = dsn
  ? readdirSync(path.join(uiDir, 'assets'), { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^[\w-]+\.js$/.test(entry.name))
      .map((entry) => `assets/${entry.name}`)
  : [];
const sourceMapsDir =
  dsn && sentryToken ? mkdtempSync(path.join(tmpdir(), 'desktop-sourcemaps-')) : undefined;
try {
  await bundleDaemon({ sourceMapsDir: sourceMapsDir && path.join(sourceMapsDir, 'daemon') });
  await bundleShell({
    sentryDsn: dsn,
    crashAssets,
    sourceMapsDir: sourceMapsDir && path.join(sourceMapsDir, 'build/app'),
  });
  if (sourceMapsDir && sentryToken) {
    cpSync(path.join(uiDir, 'assets'), path.join(sourceMapsDir, 'ui/assets'), {
      recursive: true,
      filter: (file) => !path.extname(file) || /\.js(?:\.map)?$/.test(file),
    });
    const project = app.APP_SLUG;
    run(
      'npm',
      [
        'exec',
        '--yes',
        '--package=@sentry/cli@2.58.2',
        '--',
        'sentry-cli',
        'sourcemaps',
        'upload',
        '.',
        '--release',
        `${project}@${version}`,
        '--url-prefix',
        '~',
      ],
      sourceMapsDir,
      process.platform === 'win32',
      {
        ...process.env,
        SENTRY_AUTH_TOKEN: sentryToken,
        SENTRY_URL: 'https://de.sentry.io',
        SENTRY_ORG: 'linus-westling',
        SENTRY_PROJECT: project,
      },
    );
  }
} finally {
  if (sourceMapsDir) rmSync(sourceMapsDir, { recursive: true, force: true });
}
if (target === 'win-store') {
  run(
    'dotnet',
    [
      'build',
      'store',
      '-c',
      'Release',
      '--artifacts-path',
      path.join(desktop, 'build/store-artifacts'),
      '-o',
      'build/store',
    ],
    desktop,
  );
  process.env[app.envVar('STORE_PACKAGE')] = '1';
}
// electron-builder's own CLI script, run by this Node: no .cmd shim, so no shell and no quoting on any OS.
const builder = path.join(root, 'node_modules/electron-builder/cli.js');
run(
  process.execPath,
  [
    builder,
    '--config',
    'electron-builder.config.mjs',
    '--publish',
    'never',
    ...TARGETS[/** @type {keyof typeof TARGETS} */ (target)](),
    ...extra,
  ],
  desktop,
);
console.log(`\nDone: ${path.join(desktop, 'release')}`);
