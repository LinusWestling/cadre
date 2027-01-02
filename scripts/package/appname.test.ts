import { type ChildProcess, spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build as viteBuild } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as realApp from '../../packages/shared/src/app.ts';
import { buildConfig, missingStoreEnv } from './builder-config.mjs';
import { bundleDaemon } from './bundle-daemon.mjs';
import { bundleShell } from './bundle-shell.mjs';

/**
 * D20: APP_NAME drives every visible name, the bundle id and the data dir.
 * The product name is never typed in this file: the "old" name is the real APP_NAME, the "new" one is a
 * scratch copy of packages/shared/src/app.ts with APP_NAME = 'zebra-test' aliased in for every build.
 */
const root = fileURLToPath(new URL('../../', import.meta.url));
const here = path.dirname(fileURLToPath(import.meta.url));
const OLD = realApp.APP_NAME;
const NEW = 'zebra-test';
const NEW_PREFIX = 'app.zebratest';
const containsOld = (text: string) =>
  text.toLowerCase().replaceAll('@aieditor/', '').includes(OLD.toLowerCase());

let tmp: string;
let zebra: typeof realApp;
let sharedEntry: string;

beforeAll(async () => {
  // Keep the renamed source under its workspace so it resolves dependencies even when npm doesn't hoist them.
  tmp = mkdtempSync(path.join(root, 'packages/shared/.tmp-appname-'));
  cpSync(path.join(root, 'packages/shared/src'), path.join(tmp, 'shared/src'), { recursive: true });
  const appTs = path.join(tmp, 'shared/src/app.ts');
  writeFileSync(
    appTs,
    readFileSync(appTs, 'utf8')
      .replace(/APP_NAME = '[^']*'/, `APP_NAME = '${NEW}'`)
      .replace(/APP_ID_PREFIX = '[^']*'/, `APP_ID_PREFIX = '${NEW_PREFIX}'`),
  );
  // Marks the copy's version.ts so the bundles prove `@aieditor/shared/version` comes from it, not from dist.
  const versionTs = path.join(tmp, 'shared/src/version.ts');
  writeFileSync(
    versionTs,
    `${readFileSync(versionTs, 'utf8')}\nexport const ZEBRA_VERSION_MARKER = 'zebra-version-src';\nconsole.debug(ZEBRA_VERSION_MARKER);\n`,
  );
  sharedEntry = path.join(tmp, 'shared/src/index.ts');
  zebra = await import(/* @vite-ignore */ pathToFileURL(appTs).href);
});
afterAll(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe('derived constants', () => {
  it('ids, env prefix, repo config dir and hub name all follow APP_NAME', () => {
    expect(zebra.APP_NAME).toBe(NEW);
    expect(zebra.APP_ID).toBe(`${NEW_PREFIX}.desktop`);
    expect(zebra.envVar('DATA_DIR')).toBe('ZEBRA_TEST_DATA_DIR');
    expect(zebra.REPO_CONFIG_DIR).toBe(`.${NEW}`);
    expect(zebra.HUB_MCP_NAME).toBe(`${NEW}-hub`);
    // A rename touches exactly packages/shared/src/app.ts: the two literals APP_NAME and APP_ID_PREFIX.
    for (const v of [zebra.APP_ID, zebra.APP_ENV_PREFIX, zebra.REPO_CONFIG_DIR, zebra.HUB_MCP_NAME]) {
      expect(containsOld(v)).toBe(false);
    }
  });
});

describe('electron-builder config', () => {
  it('has no trace of the old name and carries the new one everywhere', () => {
    const cfg = buildConfig(zebra, { env: {}, version: '9.9.9' });
    const text = JSON.stringify(cfg);
    expect(containsOld(text)).toBe(false);
    expect(cfg.productName).toBe(NEW);
    expect(cfg.appId).toBe(`${NEW_PREFIX}.desktop`);
    expect(cfg.extraMetadata).toMatchObject({ name: NEW, productName: NEW, version: '9.9.9' });
    expect(cfg.appx).toMatchObject({ applicationId: 'zebratest', displayName: NEW });
    expect(cfg.linux).toMatchObject({ executableName: NEW });
    expect(cfg.linux.desktop.entry.Name).toBe(NEW);
  });

  it('the shipped config file is the generator applied to the real constants', async () => {
    const cfg = (await import('../../apps/desktop/electron-builder.config.mjs')).default;
    // A checkout made from a beta tag packages the beta app.
    const { version } = cfg.extraMetadata;
    expect(cfg.productName).toBe(realApp.releaseName(version));
    expect(cfg.appId).toBe(realApp.releaseId(version));
  });

  it('a beta version makes an app of its own, with a feed that lists only betas', () => {
    const cfg = buildConfig(zebra, { env: {}, version: '1.2.0-beta.3', githubRepo: 'someone/zebra-app' });
    expect(cfg).toMatchObject({
      productName: `${NEW} Beta`,
      appId: `${NEW_PREFIX}.desktop.beta`,
      icon: 'resources/icon-beta.png',
      extraMetadata: { name: `${NEW}-beta`, productName: `${NEW} Beta` },
      publish: [
        {
          provider: 'generic',
          url: 'https://github.com/someone/zebra-app/releases/download/beta-feed',
          channel: 'beta',
        },
      ],
    });
    for (const name of [cfg.artifactName, cfg.nsis.artifactName, cfg.appImage.artifactName])
      expect(name.startsWith(`${NEW}-Beta-`)).toBe(true);
    // A build a few commits after a release is still the official app.
    expect(buildConfig(zebra, { env: {}, version: '1.2.0-3-gabc1234' }).productName).toBe(NEW);
  });

  it('unsigned local mac build needs no env; secrets come only from env', () => {
    const none = buildConfig(zebra, { env: {} });
    expect(none.dmg.sign).toBe(false);
    expect(none.mac.identity).toBe('-');
    expect(none.mac.notarize).toBe(false);
    expect(none.mac.hardenedRuntime).toBe(false);
    expect(none.publish).toBeNull();

    const apple = { APPLE_ID: 'a', APPLE_APP_SPECIFIC_PASSWORD: 'b', APPLE_TEAM_ID: 'c' };
    const signedOnly = buildConfig(zebra, { env: { CSC_LINK: 'x' } });
    expect('identity' in signedOnly.mac).toBe(false);
    expect(signedOnly.mac.notarize).toBe(false);
    const full = buildConfig(zebra, { env: { CSC_LINK: 'x', ...apple } });
    // Stapling changes the disk image. Keep only the update ZIP in the signed build's feed.
    expect(full.dmg).toMatchObject({ sign: true, writeUpdateInfo: false });
    expect(full.mac).toMatchObject({ hardenedRuntime: true, notarize: true });
    const optOut = buildConfig(zebra, { env: { CSC_LINK: 'x', ...apple, ZEBRA_TEST_SKIP_NOTARIZE: '1' } });
    expect(optOut.mac.notarize).toBe(false);
    const keychain = buildConfig(zebra, { env: { ZEBRA_TEST_MAC_SIGN: '1', ...apple } });
    expect(keychain.mac).toMatchObject({ hardenedRuntime: true, notarize: true });
    expect('identity' in keychain.mac).toBe(false);
  });

  it('update feed comes from <PREFIX>_UPDATE_URL only', () => {
    const cfg = buildConfig(zebra, { env: { ZEBRA_TEST_UPDATE_URL: 'https://updates.example.test/app' } });
    expect(cfg.publish).toEqual([{ provider: 'generic', url: 'https://updates.example.test/app' }]);
    expect(
      buildConfig(zebra, { env: { [`${OLD.toUpperCase()}_UPDATE_URL`]: 'https://x.test' } }).publish,
    ).toBeNull();
  });

  it('GitHub Releases feed: from the repo name only, no token; a generic URL still wins', () => {
    const gh = buildConfig(zebra, { env: {}, githubRepo: 'someone/zebra-app' });
    expect(gh.publish).toEqual([
      { provider: 'github', owner: 'someone', repo: 'zebra-app', releaseType: 'release' },
    ]);
    expect(gh.extraMetadata.homepage).toBe('https://github.com/someone/zebra-app/releases');
    expect(JSON.stringify(gh)).not.toMatch(/token/i);
    const generic = buildConfig(zebra, {
      env: { ZEBRA_TEST_UPDATE_URL: 'https://updates.example.test/app' },
      githubRepo: 'someone/zebra-app',
    });
    expect(generic.publish).toEqual([{ provider: 'generic', url: 'https://updates.example.test/app' }]);
    expect(buildConfig(zebra, { env: {} }).extraMetadata).not.toHaveProperty('homepage');
  });

  it('Windows: NSIS installer by default (per-user wizard, data kept), appx for the Store; node-pty ships', () => {
    const cfg = buildConfig(zebra, { env: {}, version: '1.2.3' });
    expect(cfg.win.target).toEqual([{ target: 'nsis', arch: ['x64'] }]);
    expect(cfg.nsis).toMatchObject({ oneClick: false, perMachine: false, deleteAppDataOnUninstall: false });
    // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder macro
    expect(cfg.nsis.artifactName).toBe('${productName}-Setup-${version}.${ext}');
    expect(cfg.extraResources.some((r: { to: string }) => r.to === 'daemon/node_modules/node-pty')).toBe(
      true,
    );
  });

  it('includes the Store helper only for the Store package', () => {
    const helper = { from: 'build/store', to: 'store' };
    expect(buildConfig(zebra, { env: {} }).extraResources).not.toContainEqual(helper);
    expect(buildConfig(zebra, { env: { ZEBRA_TEST_STORE_PACKAGE: '1' } }).extraResources).toContainEqual(
      helper,
    );
  });

  it('Windows Store identity: placeholders are marked, real values come from env', () => {
    expect(missingStoreEnv(zebra, {})).toEqual([
      'ZEBRA_TEST_WIN_STORE_IDENTITY_NAME',
      'ZEBRA_TEST_WIN_STORE_PUBLISHER',
      'ZEBRA_TEST_WIN_STORE_PUBLISHER_DISPLAY_NAME',
    ]);
    const bare = buildConfig(zebra, { env: {} }).appx;
    expect(
      `${bare.identityName} ${bare.publisher} ${bare.publisherDisplayName}`.match(/PLACEHOLDER/g),
    ).toHaveLength(3);
    const env = {
      ZEBRA_TEST_WIN_STORE_IDENTITY_NAME: '12345.Zebra',
      ZEBRA_TEST_WIN_STORE_PUBLISHER: 'CN=ABCDEF',
      ZEBRA_TEST_WIN_STORE_PUBLISHER_DISPLAY_NAME: 'Zebra Co',
    };
    expect(missingStoreEnv(zebra, env)).toEqual([]);
    expect(buildConfig(zebra, { env }).appx).toMatchObject({
      identityName: '12345.Zebra',
      publisher: 'CN=ABCDEF',
      publisherDisplayName: 'Zebra Co',
    });
  });

  it('uses the reserved Store title without renaming the desktop app', () => {
    const env = { ZEBRA_TEST_WIN_STORE_DISPLAY_NAME: 'Zebra – Coding Agents' };
    const cfg = buildConfig(zebra, { env });
    expect(cfg.productName).toBe(NEW);
    expect(cfg.appx.displayName).toBe('Zebra – Coding Agents');
    expect(cfg.appx.applicationId).toBe('zebratest');
  });

  it('matches the snapshot for each platform (fixed fake name, no env)', () => {
    const fake = {
      APP_NAME: 'Snapshot App',
      APP_ID: 'test.snapshot.desktop',
      envVar: (n: string) => `SNAPSHOT_APP_${n}`,
      isBeta: () => false,
      releaseName: () => 'Snapshot App',
      releaseId: () => 'test.snapshot.desktop',
    };
    const cfg = buildConfig(fake, { env: {}, version: '1.2.3' });
    expect(cfg).toMatchSnapshot();
  });
});

describe('bundles', () => {
  it('daemon bundle: new name present, old name absent, no mock agent code (launch refuses it when packaged), no workspace imports', async () => {
    const code = await bundleDaemon({ sharedEntry, write: false, minify: true });
    expect(code).toContain(NEW);
    expect(containsOld(code)).toBe(false);
    // `resolveLaunch` is bundled and names the mock entry path, but refuses it in a packaged build;
    // none of the mock agent's own code (personas, scenarios, its state dir) is in the bundle.
    expect(code).toContain('is not allowed in a packaged build');
    expect(code).not.toMatch(/MOCK_STATE_DIR|MOCK_SCENARIO|personaFor/);
    expect(code).not.toMatch(/from\s*["']@aieditor/);
    expect(code).toContain('zebra-version-src'); // `@aieditor/shared/version` bundled from source
  });

  it('shell bundle: sets the app name from APP_NAME, old name absent', async () => {
    const plain = await bundleShell({ sharedEntry, write: false });
    // A module shared with a dynamic import may have a separate declaration and initializer.
    expect(plain).toMatch(/^(?:const |\s*)APP_NAME = "zebra-test";/m);
    expect(plain).toMatch(
      /releaseName = \(version\) => isBeta\(version\) \? `\$\{APP_NAME\} Beta` : APP_NAME/,
    );
    expect(plain).toMatch(/app\.setName\(name\)/);
    const min = await bundleShell({ sharedEntry, write: false, minify: true });
    expect(min).toContain(NEW);
    expect(containsOld(min)).toBe(false);
    expect(min).not.toMatch(/from\s*["']@aieditor/);
    expect(min).toContain('zebra-version-src');
  });

  it('only embeds the packaging DSN when supplied and stages maps outside the shell and daemon', async () => {
    const dsn = 'http://fake@127.0.0.1:8137/42';
    const asset = 'assets/index-safe-build.js';
    const daemon = path.join(tmp, 'bundle-daemon');
    const maps = path.join(tmp, 'maps');
    const plain = await bundleShell({ sharedEntry, write: false });
    expect(plain).not.toContain('__DESKTOP_SENTRY_DSN__');
    expect(plain).not.toContain(dsn);
    const enabled = await bundleShell({
      sharedEntry,
      sentryDsn: dsn,
      crashAssets: [asset],
      write: false,
      sourceMapsDir: path.join(maps, 'build/app'),
    });
    expect(enabled).toContain(dsn);
    expect(enabled).toContain(asset);
    expect(enabled).not.toContain('//# sourceMappingURL=main.mjs.map');
    const daemonCode = await bundleDaemon({
      outFile: path.join(daemon, 'daemon.mjs'),
      sharedEntry,
      write: false,
      sourceMapsDir: path.join(maps, 'daemon'),
    });
    expect(daemonCode).not.toContain('//# sourceMappingURL=daemon.mjs.map');
    for (const map of ['build/app/main.mjs.map', 'daemon/daemon.mjs.map']) {
      const parsed = JSON.parse(readFileSync(path.join(maps, map), 'utf8'));
      expect(parsed.mappings).toBeTruthy();
      expect(parsed.sources).toEqual(expect.arrayContaining([expect.stringMatching(/src\/main\.ts$/)]));
    }
  });

  it('built UI: title, html and js carry the new name only', async () => {
    const ui = path.join(tmp, 'ui');
    mkdirSync(path.join(ui, 'src'), { recursive: true });
    cpSync(path.join(root, 'packages/ui/index.html'), path.join(ui, 'index.html'));
    cpSync(path.join(root, 'packages/ui/vite.config.ts'), path.join(ui, 'vite.config.ts'));
    writeFileSync(
      path.join(ui, 'src/main.tsx'),
      [
        "import { APP_NAME, envVar } from '@aieditor/shared';",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: source text of the stub module
        "document.body.textContent = `${APP_NAME} ${envVar('DATA_DIR')}`;",
      ].join('\n'),
    );
    await viteBuild({ root: ui, configFile: path.join(ui, 'vite.config.ts'), logLevel: 'silent' });
    const dist = path.join(ui, 'dist');
    const html = readFileSync(path.join(dist, 'index.html'), 'utf8');
    expect(html).toContain(`<title>${NEW}</title>`);
    const js = readdirSync(path.join(dist, 'assets'))
      .filter((f) => f.endsWith('.js'))
      .map((f) => readFileSync(path.join(dist, 'assets', f), 'utf8'))
      .join('\n');
    expect(js).toContain(NEW);
    expect(containsOld(html + js)).toBe(false);
  });

  it('the bundled daemon runs with the new env prefix and reports the new name', async () => {
    const dir = path.join(tmp, 'run');
    const file = path.join(dir, 'daemon.mjs');
    const dataDir = path.join(dir, 'data');
    await bundleDaemon({ outFile: file, sharedEntry });
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME };
    Object.assign(env, {
      ZEBRA_TEST_DATA_DIR: dataDir,
      ZEBRA_TEST_PORT: '0',
      ZEBRA_TEST_DESKTOP_TOKEN: 'test-token',
      ZEBRA_TEST_UI_DIR: path.join(tmp, 'ui/dist'),
    });
    const child: ChildProcess = spawn(process.execPath, [file], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      const url = await new Promise<string>((resolve, reject) => {
        let out = '';
        const t = setTimeout(() => reject(new Error(`daemon did not start: ${out}`)), 15_000);
        const on = (b: Buffer) => {
          out += b.toString();
          const m = out.match(/"url":"(http:\/\/127\.0\.0\.1:\d+)"/);
          if (m?.[1]) {
            clearTimeout(t);
            resolve(m[1]);
          }
        };
        child.stdout?.on('data', on);
        child.stderr?.on('data', on);
        child.on('exit', (c) => reject(new Error(`daemon exited ${c}: ${out}`)));
      });
      const health = (await (await fetch(`${url}/api/health`)).json()) as { name: string };
      expect(health.name).toBe(NEW);
      expect(existsSync(dataDir)).toBe(true); // the data dir came from ZEBRA_TEST_DATA_DIR
      expect(readdirSync(dir).some((f) => containsOld(f))).toBe(false);
    } finally {
      // It still writes to its data dir while it shuts down: the folder is removed only after that.
      if (child.exitCode === null && child.signalCode === null) {
        const gone = new Promise((r) => child.once('exit', r));
        child.kill('SIGTERM');
        await gone;
      }
    }
  });
});

describe('static source guard', () => {
  interface Entry {
    file: string;
    fix?: boolean;
    reason: string;
  }
  const allow: Entry[] = JSON.parse(readFileSync(path.join(here, 'appname-allowlist.json'), 'utf8')).entries;
  const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'release', 'coverage', '__snapshots__']);
  const EXT = /\.(ts|tsx|cts|mts|js|mjs|cjs|css|html)$/;

  function walk(dir: string, out: string[] = []): string[] {
    if (!existsSync(dir)) return out;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name) || e.name.startsWith('.tmp-')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, out);
      else if (EXT.test(e.name)) out.push(p);
    }
    return out;
  }
  const stripComments = (src: string) =>
    src
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

  it('keeps identifiers separated when ignoring comments', () => {
    expect(stripComments('one<!-- note -->two')).toBe('one two');
  });

  it('only packages/shared/src/app.ts names the product (comments and @scope/ imports aside)', () => {
    const roots = [
      ...['packages', 'apps'].flatMap((g) =>
        readdirSync(path.join(root, g)).map((p) => path.join(root, g, p, 'src')),
      ),
      path.join(root, 'scripts'),
      path.join(root, 'packages/ui/index.html'),
      path.join(root, 'apps/desktop/electron-builder.config.mjs'),
    ];
    const files = roots.flatMap((r) => (EXT.test(r) ? [r] : walk(r)));
    const exempt = new Set([path.join(root, 'packages/shared/src/app.ts')]);
    const offenders: string[] = [];
    for (const f of files) {
      if (exempt.has(f)) continue;
      const rel = path.relative(root, f);
      // The test itself reads the name from APP_NAME, never as a literal.
      const lines = stripComments(readFileSync(f, 'utf8')).split('\n');
      lines.forEach((line, i) => {
        if (containsOld(line)) offenders.push(`${rel}:${i + 1}: ${line.trim().slice(0, 100)}`);
      });
    }
    const allowed = new Set(allow.map((a) => a.file));
    const unexpected = offenders.filter((o) => !allowed.has(o.split(':')[0] as string));
    expect(unexpected, `literal product name outside app.ts:\n${unexpected.join('\n')}`).toEqual([]);
    // Allowlist entries must still be needed, so fixed offenders do not linger.
    const hit = new Set(offenders.map((o) => o.split(':')[0]));
    expect(
      allow.filter((a) => !hit.has(a.file)).map((a) => a.file),
      'stale allowlist entries',
    ).toEqual([]);
  });
});
