/**
 * Builds the whole electron-builder configuration from the product constants (D20).
 * No literal product name lives here: every name, id and env var comes from `app`, which is
 * the namespace of packages/shared/src/app.ts ({ APP_NAME, APP_ID, envVar }).
 *
 * Secrets and real identities come ONLY from the environment (never committed):
 *   macOS signing      CSC_LINK / CSC_KEY_PASSWORD (or CSC_NAME, or `<PREFIX>_MAC_SIGN=1` for a keychain identity)
 *   macOS notarization APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID, or APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER
 *                      (skipped when absent or `<PREFIX>_SKIP_NOTARIZE=1`)
 *   Windows Store      <PREFIX>_WIN_STORE_IDENTITY_NAME / _PUBLISHER / _PUBLISHER_DISPLAY_NAME
 *   Auto-update feed   `githubRepo` ("owner/name", GitHub provider; no token is ever baked in, so a private repo
 *                      just fails the check calmly) or <PREFIX>_UPDATE_URL (generic provider, wins when set);
 *                      neither = the build has no update feed
 */

/** @typedef {{ APP_NAME: string, APP_ID: string, envVar: (name: string) => string, isBeta: (version: string) => boolean, releaseName: (version: string) => string, releaseId: (version: string) => string }} AppConstants */

/** The release that holds only the beta's update feed (release.yml keeps it on the newest beta). */
export const BETA_FEED = 'beta-feed';

/** Lower-case, npm-safe name derived from the product name. */
export const slugOf = (/** @type {string} */ appName) =>
  appName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** Appx `applicationId`: alphanumeric fields, must start with a letter. */
export const appxApplicationId = (/** @type {string} */ appName) => {
  const id = appName.replace(/[^A-Za-z0-9]/g, '');
  return /^[A-Za-z]/.test(id) ? id : `App${id}`;
};

const present = (/** @type {string | undefined} */ v) => typeof v === 'string' && v.trim() !== '';

/** Env var names (suffixes, without the app prefix) that the Windows Store build needs. */
export const STORE_ENV = [
  'WIN_STORE_IDENTITY_NAME',
  'WIN_STORE_PUBLISHER',
  'WIN_STORE_PUBLISHER_DISPLAY_NAME',
];

/**
 * Full env var names still unset for a real Microsoft Store build.
 * @param {AppConstants} app
 * @param {NodeJS.ProcessEnv} env
 */
export function missingStoreEnv(app, env = process.env) {
  return STORE_ENV.map((n) => app.envVar(n)).filter((n) => !present(env[n]));
}

/**
 * @param {AppConstants} app
 * @param {{ env?: NodeJS.ProcessEnv, version?: string, electronVersion?: string, githubRepo?: string }} [opts]
 */
export function buildConfig(app, { env = process.env, version, electronVersion, githubRepo } = {}) {
  const { envVar } = app;
  // A beta version makes a separate app (D140): other name, id, data folder, icon and update feed.
  const beta = app.isBeta(version ?? '');
  const appName = app.releaseName(version ?? '');
  const appId = app.releaseId(version ?? '');
  // File names without a space: GitHub would rename the asset, and the update feed would not find it.
  // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder macro
  const file = beta ? appName.replaceAll(' ', '-') : '${productName}';
  const slug = slugOf(appName);

  // --- macOS signing / notarization -------------------------------------------------------
  const signing = present(env.CSC_LINK) || present(env.CSC_NAME) || env[envVar('MAC_SIGN')] === '1';
  const appleCreds =
    (present(env.APPLE_ID) && present(env.APPLE_APP_SPECIFIC_PASSWORD) && present(env.APPLE_TEAM_ID)) ||
    (present(env.APPLE_API_KEY) && present(env.APPLE_API_KEY_ID) && present(env.APPLE_API_ISSUER));
  const notarize = signing && appleCreds && env[envVar('SKIP_NOTARIZE')] !== '1';

  // --- Windows Store identity (placeholders are refused by `package.mjs --store-release`) ----
  const appxId = appxApplicationId(appName);
  const store = (/** @type {string} */ n, /** @type {string} */ placeholder) => {
    const v = env[envVar(n)];
    return present(v) ? /** @type {string} */ (v).trim() : placeholder;
  };

  // --- auto-update feed (generic provider; none when the env var is unset: no phoning home) --
  const updateUrl = env[envVar('UPDATE_URL')];
  const [ghOwner, ghRepo] = present(githubRepo) ? /** @type {string} */ (githubRepo).split('/') : [];
  const github = ghOwner && ghRepo ? { owner: ghOwner, repo: ghRepo } : null;

  return {
    appId,
    productName: appName,
    ...(electronVersion ? { electronVersion } : {}),
    // Module resolution is bundled (scripts/package/bundle-*.mjs), so the app needs no workspaces at runtime.
    extraMetadata: {
      name: slug,
      productName: appName,
      description: appName,
      main: 'build/app/main.mjs',
      // Where "Check for updates" sends people when the feed can't be read (private repo, offline).
      ...(github ? { homepage: `https://github.com/${github.owner}/${github.repo}/releases` } : {}),
      ...(version ? { version } : {}),
    },
    directories: { output: 'release', buildResources: 'resources' },
    files: ['build/app/**', 'package.json'],
    extraResources: [
      ...(env[envVar('STORE_PACKAGE')] === '1' ? [{ from: 'build/store', to: 'store' }] : []),
      { from: '../../packages/ui/dist', to: 'ui', filter: ['**/*', '!**/*.map'] },
      // The bundled daemon (utilityProcess entry). Mock agents are deliberately NOT shipped.
      { from: 'build/daemon', to: 'daemon' },
      // node-pty is external to the daemon bundle: it must sit next to daemon.mjs as node_modules/node-pty.
      // N-API prebuilds load in Electron's utility process as they are (build/Release exists only where none
      // fits and it was compiled at install time). Tests, sources and debug symbols stay out.
      {
        from: '../../node_modules/node-pty',
        to: 'daemon/node_modules/node-pty',
        filter: [
          'package.json',
          'lib/**/*',
          'prebuilds/**/*',
          'build/Release/*.node',
          '!**/*.test.js*',
          '!**/*.map',
          '!**/*.pdb',
        ],
      },
    ],
    asar: true,
    asarUnpack: ['**/*.node'], // node-pty (W3 adds it)
    // The owner's rule: no native rebuilds as a side effect of packaging. W3 handles node-pty's ABI once.
    npmRebuild: false,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder macro
    artifactName: file + '-${version}-${os}-${arch}.${ext}',
    ...(beta ? { icon: 'resources/icon-beta.png' } : {}),
    ...(present(updateUrl)
      ? { publish: [{ provider: 'generic', url: updateUrl }] }
      : github
        ? {
            publish: [
              beta
                ? {
                    provider: 'generic',
                    url: `https://github.com/${github.owner}/${github.repo}/releases/download/${BETA_FEED}`,
                    channel: 'beta', // beta.yml, beta-mac.yml, beta-linux.yml
                  }
                : { provider: 'github', owner: github.owner, repo: github.repo, releaseType: 'release' },
            ],
          }
        : { publish: null }),
    // Ad-hoc builds: a designated requirement the next version can satisfy, so auto-update installs it.
    ...(signing ? {} : { afterSign: '../../scripts/package/after-sign.mjs' /* relative to apps/desktop */ }),
    mac: {
      target: [{ target: 'dmg' }, { target: 'zip' }], // zip is what auto-update downloads
      category: 'public.app-category.developer-tools',
      // '-' = ad-hoc signature when no certificate is set; undefined = electron-builder picks the signing identity.
      // Not null: an unsigned download keeps Electron's stale signature and macOS calls it "damaged".
      ...(signing ? {} : { identity: '-' }),
      hardenedRuntime: signing,
      gatekeeperAssess: false,
      notarize,
    },
    dmg: {
      // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder macro
      title: '${productName} ${version}',
      sign: signing,
      // Release CI staples the DMG after packaging. Only the unchanged ZIP belongs in the update feed.
      ...(notarize ? { writeUpdateInfo: false } : {}),
    },
    // The default Windows target is the NSIS installer for GitHub Releases (unsigned for now).
    // The Microsoft Store package (D19, appx) is `package.mjs win-store`; the Store signs and updates it.
    win: { target: [{ target: 'nsis', arch: ['x64'] }] },
    nsis: {
      oneClick: false, // a normal wizard: pick the folder, desktop and Start menu shortcuts
      perMachine: false, // per-user install: no administrator prompt
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      deleteAppDataOnUninstall: false, // projects, sessions and settings survive an uninstall
      // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder macro
      artifactName: file + '-Setup-${version}.${ext}',
    },
    appx: {
      applicationId: appxId,
      displayName: store('WIN_STORE_DISPLAY_NAME', appName),
      identityName: store('WIN_STORE_IDENTITY_NAME', `${appxId}.UNSET-PLACEHOLDER`),
      publisher: store('WIN_STORE_PUBLISHER', 'CN=UNSET-PLACEHOLDER'),
      publisherDisplayName: store('WIN_STORE_PUBLISHER_DISPLAY_NAME', `${appName} (UNSET PLACEHOLDER)`),
      languages: ['en-US'],
    },
    linux: {
      target: [{ target: 'AppImage' }], // Flathub later
      category: 'Development',
      executableName: slug,
      synopsis: appName,
      desktop: { entry: { Name: appName, StartupWMClass: appName, Categories: 'Development;' } },
    },
    // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder macro
    appImage: { artifactName: file + '-${version}-${arch}.${ext}' },
  };
}
