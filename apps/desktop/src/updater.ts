import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { envVar, isBeta, type UpdateEvent, type UpdateReleaseNotes } from '@aieditor/shared';
import { app, autoUpdater as squirrel } from 'electron';
import { createInstaller, settlesWithin, squirrelStage } from './install.ts';
import { storeCommands, storeUpdate } from './storeUpdate.ts';

interface UpdateSupport {
  enabled: boolean;
  store?: boolean;
  reason?: string;
  /** Runtime feed override (`<PREFIX>_UPDATE_URL`); otherwise the feed baked into app-update.yml at build time. */
  feedUrl?: string;
}

/**
 * Updates run only in a packaged build that has a feed. No feed (env unset at build and at runtime)
 * = no network call at all. The Windows Store build never self-updates (the Store does, D19), and
 * Linux only for AppImage (the one format electron-updater supports there).
 */
function updateSupport(): UpdateSupport {
  if (!app.isPackaged) return { enabled: false, reason: 'development build' };
  if (process.windowsStore) return { enabled: true, store: true };
  if (process.platform === 'linux' && !process.env.APPIMAGE)
    return { enabled: false, reason: 'not an AppImage' };
  const feedUrl = process.env[envVar('UPDATE_URL')]?.trim() || undefined;
  if (!feedUrl && !existsSync(path.join(process.resourcesPath, 'app-update.yml'))) {
    return { enabled: false, reason: 'no update feed configured' };
  }
  return { enabled: true, feedUrl };
}

/** The releases page baked into the packaged package.json (`homepage`) when the build has a GitHub feed. */
function releasesUrl(): string | undefined {
  try {
    const pkg = JSON.parse(readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8')) as {
      homepage?: unknown;
    };
    return typeof pkg.homepage === 'string' && /^https:\/\//.test(pkg.homepage) ? pkg.homepage : undefined;
  } catch {
    return undefined;
  }
}

const SIX_HOURS = 6 * 60 * 60 * 1000;
const ACTIVITY_THROTTLE = 15 * 60 * 1000;

/** The notes of every release this update brings. A feed also lists older releases, and GitHub's lists betas too. */
function notesOf(raw: unknown, version: string): UpdateReleaseNotes[] {
  const installed = app.getVersion();
  return Array.isArray(raw)
    ? raw
        .map((n) => ({
          version: String((n as { version?: unknown })?.version ?? version),
          note: String((n as { note?: unknown })?.note ?? ''),
        }))
        .filter((n) => isBeta(releaseVersion(n.version)) === isBeta(version) && newer(n.version, installed))
    : typeof raw === 'string'
      ? [{ version, note: raw }]
      : [];
}

type AppUpdater = import('electron-updater').AppUpdater;
type UpdateInfo = NonNullable<Awaited<ReturnType<AppUpdater['checkForUpdates']>>>['updateInfo'];
type DownloadedUpdate = import('electron-updater').UpdateDownloadedEvent;

const FINAL_CHECK_MS = 5_000;
const FINAL_DOWNLOAD_MS = 120_000;

function updateEvent(info: UpdateInfo, state: 'available' | 'downloaded'): UpdateEvent & { version: string } {
  return {
    state,
    version: info.version,
    notes: notesOf(info.releaseNotes, info.version),
    releasesUrl: releasesUrl(),
  };
}

function fileIdentity(file: string): string | undefined {
  try {
    const stat = statSync(file);
    if (stat.isFile()) return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return undefined;
  }
}

/** Ignores the optional tag prefix and build metadata. */
function releaseVersion(version: string): string {
  return version.replace(/^v/, '').split('+')[0] ?? version;
}

/** Within one channel (X.Y.Z, or X.Y.Z-beta.N): the two are never compared with each other. */
function newer(a: string, b: string): boolean {
  return releaseVersion(a).localeCompare(releaseVersion(b), 'en', { numeric: true }) > 0;
}

interface ReadyUpdate {
  event: UpdateEvent & { version: string };
  file: string;
  identity: string;
  packageFile?: string;
}

interface Refresh {
  probe: Promise<void>;
  done: Promise<void>;
  skipDownload: boolean;
  cancelDownload?: () => void;
  gettingVersion?: string;
}

export type Updater = ReturnType<typeof createUpdater>;

/** Wires electron-updater to the UI. `emit` is called for every state change. */
export function createUpdater(
  emit: (e: UpdateEvent) => void,
  beforeInstall: () => Promise<void>,
  windowHandle: () => Buffer | undefined = () => undefined,
) {
  const support = updateSupport();
  let last: UpdateEvent = { state: 'none' };
  let updater: AppUpdater | null = null;
  let timer: NodeJS.Timeout | null = null;
  let lastCheck = Number.NEGATIVE_INFINITY;
  let refresh: Refresh | undefined;
  let ready: ReadyUpdate | undefined;
  let transfer: { info?: DownloadedUpdate } | undefined;
  let restarting = false;
  const stage = process.platform === 'darwin' ? squirrelStage(squirrel) : undefined;

  const set = (e: UpdateEvent) => {
    last = e;
    emit(e);
  };
  const store = support.store ? storeUpdate(set, storeCommands(windowHandle)) : undefined;
  const errorState = (error: unknown) =>
    set({
      state: 'error',
      error: error instanceof Error ? error.message : String(error),
      releasesUrl: releasesUrl(),
    });

  function usable(update: ReadyUpdate): boolean {
    // In electron-updater 6 the cache helper is the installer pointer on Windows/Linux.
    // Cleanup can clear that pointer even if deleting the old file fails.
    const cache = (updater as unknown as { downloadedUpdateHelper?: { file: string | null } | null })
      ?.downloadedUpdateHelper;
    return (
      cache?.file === update.file &&
      fileIdentity(update.file) === update.identity &&
      (!update.packageFile || !!fileIdentity(update.packageFile))
    );
  }

  const installer = createInstaller({
    prepare: async () => {
      if (!ready || !usable(ready)) throw new Error('The downloaded update is no longer available');
      await stage?.prepare(ready);
    },
    shutdown: beforeInstall,
    quitAndInstall: () => updater?.quitAndInstall(),
    failed: (installError) => {
      restarting = false;
      if (ready && usable(ready)) set({ ...ready.event, installError });
      else {
        ready = undefined;
        errorState(installError);
      }
    },
    recover: () => {
      app.relaunch();
      app.exit(0);
    },
  });

  async function load(): Promise<AppUpdater | null> {
    if (!support.enabled || store) return null;
    if (updater) return updater;
    const mod = (await import('electron-updater')) as unknown as {
      autoUpdater?: AppUpdater;
      default?: { autoUpdater: AppUpdater };
    };
    const u = mod.autoUpdater ?? mod.default?.autoUpdater;
    if (!u) return null;
    u.autoDownload = false;
    u.autoInstallOnAppQuit = false; // installing is always an explicit Update action
    // The official app never sees a beta. The beta reads a feed of its own that lists nothing else (D140).
    u.allowPrerelease = false;
    u.fullChangelog = true;
    u.logger = null;
    if (support.feedUrl) u.setFeedURL({ provider: 'generic', url: support.feedUrl });
    u.on('update-downloaded', (info) => {
      if (transfer) transfer.info = info;
    });
    // Check and download errors are handled by their promises. Native install errors arrive as events.
    u.on('error', () => installer.error());
    updater = u;
    return u;
  }

  function publishReady(): void {
    if (ready) set(restarting ? { ...ready.event, installing: true } : ready.event);
  }

  function beginRefresh(): Refresh {
    if (refresh) return refresh;
    lastCheck = Date.now();
    const probe = (async () => {
      const u = await load();
      if (!u) {
        set(
          support.enabled
            ? { state: 'none' }
            : { state: 'off', reason: support.reason ?? 'updates are off', releasesUrl: releasesUrl() },
        );
        return;
      }
      if (!ready) set({ state: 'checking' });
      return { u, result: await u.checkForUpdates() };
    })();
    const round: Refresh = {
      probe: probe.then(
        () => {},
        () => {},
      ),
      done: Promise.resolve(),
      skipDownload: false,
    };
    round.done = probe
      .then(async (checked) => {
        if (!checked || round.skipDownload) return;
        const { u, result } = checked;
        if (ready && !usable(ready)) ready = undefined;
        if (!result?.isUpdateAvailable || !result.cancellationToken) {
          if (!ready) set({ state: 'none' });
          return;
        }
        const { updateInfo, cancellationToken } = result;
        if (ready && !newer(updateInfo.version, ready.event.version)) return;

        round.cancelDownload = () => cancellationToken.cancel();
        round.gettingVersion = updateInfo.version;
        const available = updateEvent(updateInfo, 'available');
        if (!ready) set(available);
        else if (restarting) set({ ...ready.event, installing: true, gettingVersion: updateInfo.version });

        const currentTransfer: { info?: DownloadedUpdate } = {};
        transfer = currentTransfer;
        try {
          const files = await u.downloadUpdate(cancellationToken);
          const { info } = currentTransfer;
          const identity = info && fileIdentity(info.downloadedFile);
          if (!info || !identity) throw new Error('The update download did not produce an installer');
          ready = {
            event: updateEvent(info, 'downloaded'),
            file: info.downloadedFile,
            identity,
            packageFile: files[1],
          };
          if (!usable(ready)) throw new Error('The downloaded update is no longer available');
          publishReady();
        } finally {
          transfer = undefined;
          round.cancelDownload = undefined;
          round.gettingVersion = undefined;
        }
      })
      .catch((error: unknown) => {
        if (round.skipDownload) return;
        if (ready && !usable(ready)) ready = undefined;
        if (!ready) errorState(error);
        else if (last.gettingVersion) publishReady();
      })
      .finally(() => {
        refresh = undefined;
      });
    refresh = round;
    return round;
  }

  async function check(): Promise<void> {
    if (store) {
      lastCheck = Date.now();
      return store.check();
    }
    if (!restarting && !stage?.pending()) await beginRefresh().done;
  }

  return {
    support,
    state: () => last,
    check,
    start(): void {
      if (!support.enabled || timer) return;
      setTimeout(() => void check(), 10_000).unref();
      timer = setInterval(() => void check(), SIX_HOURS);
      timer.unref();
    },
    activity(): void {
      if (support.enabled && Date.now() - lastCheck >= ACTIVITY_THROTTLE) void check();
    },
    stop: () => store?.stop(),
    async restart(): Promise<void> {
      if (store) return store.install();
      if (!ready || restarting) return;
      restarting = true;
      set({ ...ready.event, installing: true, gettingVersion: refresh?.gettingVersion });
      if (!stage?.pending()) {
        const round = beginRefresh();
        if (!(await settlesWithin(round.probe, FINAL_CHECK_MS))) round.skipDownload = true;
        if (round.cancelDownload && !(await settlesWithin(round.done, FINAL_DOWNLOAD_MS))) {
          round.cancelDownload?.();
        }
        // Cancellation must finish before install: it can still clear the pending cache.
        if (!round.skipDownload) await round.done;
      }
      if (!ready || !usable(ready)) {
        restarting = false;
        ready = undefined;
        if (last.state !== 'error')
          errorState('The downloaded update is no longer available. Check again to retry.');
        return;
      }
      await installer.install();
    },
  };
}
