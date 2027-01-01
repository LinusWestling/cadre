import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  APP_NAME,
  type CrashReportState,
  envVar,
  LEGACY_APP_NAMES,
  type MenuEvent,
  releaseId,
  releaseName,
  type UpdateEvent,
} from '@aieditor/shared';
import { versionFromGit } from '@aieditor/shared/version';
import { app, dialog, ipcMain, powerMonitor, powerSaveBlocker } from 'electron';
import { createAppearanceStore } from './appearance.ts';
import { desktopCrashReports } from './crashReports.ts';
import { markQuitting, requestDaemonShutdown, startDaemon, stopDaemon } from './daemon.ts';
import { registerIpc } from './ipc.ts';
import { createKeepAwake } from './keepAwake.ts';
import { adoptLegacyData } from './legacyData.ts';
import { createOpenAtLogin } from './loginItem.ts';
import { installMenu } from './menu.ts';
import { isSameOrigin } from './navigation.ts';
import { confirmQuit, guardWindowClose, isQuitConfirmed, quitNow, requestQuit } from './quit.ts';
import { createUpdater } from './updater.ts';
import {
  createWindow,
  currentWindow,
  hasWindow,
  menuSubscribe,
  send,
  setOverlayColors,
  showWindow,
} from './window.ts';

/**
 * Electron shell, composition root. Owns no product logic: it starts the daemon as a utility process
 * (daemon.ts), hands it a per-launch desktop token, and shows the daemon-served UI (window.ts).
 * D14: quitting the app stops the daemon, and with it every session, dev server and tunnel.
 */
declare const __DESKTOP_SENTRY_DSN__: string | undefined;
declare const __DESKTOP_CRASH_ASSETS__: readonly string[];

const here = path.dirname(fileURLToPath(import.meta.url));

// A checkout uses the official app's data folder, whatever tag it was made from.
const installedVersion = app.isPackaged ? app.getVersion() : '';
const name = releaseName(installedVersion);
app.setName(name);
// Before the single-instance lock: it lives in the data folder this may move (D41).
// Only the official app: the beta starts with data of its own.
if (name === APP_NAME) adoptLegacyData(app.getPath('appData'), name, LEGACY_APP_NAMES);
if (process.platform === 'win32') app.setAppUserModelId(releaseId(installedVersion));
if (!app.requestSingleInstanceLock()) app.quit();

const token = randomBytes(32).toString('base64url');
// One version everywhere: an installer carries its release tag; a checkout asks git for the latest tag.
const appVersion = app.isPackaged ? app.getVersion() : (versionFromGit(here) ?? app.getVersion());
let rendererFiles = new Map<string, string>();
const mainFiles = new Map([
  [import.meta.url, 'build/app/main.mjs'],
  [fileURLToPath(import.meta.url), 'build/app/main.mjs'],
]);
const daemonFile = path.join(process.resourcesPath, 'daemon', 'daemon.mjs');
const daemonFiles = new Map([
  [pathToFileURL(daemonFile).href, 'daemon/daemon.mjs'],
  [daemonFile, 'daemon/daemon.mjs'],
]);
let crashReports: Awaited<ReturnType<typeof desktopCrashReports>> | undefined;

let port = 0;
let daemonStopped = false;
let daemonStopRequested = false;

const updater = createUpdater(
  (e: UpdateEvent) => send('desktop:update', e),
  async () => {
    confirmQuit(); // the user asked for this restart; it must not be intercepted
    await requestDaemonShutdown();
    daemonStopped = true;
  },
);

async function openWindow(): Promise<void> {
  const url = new URL(process.env[envVar('UI_URL')] ?? `http://127.0.0.1:${port}`);
  if (typeof __DESKTOP_CRASH_ASSETS__ !== 'undefined') {
    rendererFiles = new Map(
      __DESKTOP_CRASH_ASSETS__.map((asset) => [`http://127.0.0.1:${port}/${asset}`, `ui/${asset}`]),
    );
  }
  // The token rides in the fragment: never sent over HTTP, removed by the UI on load.
  url.hash = `token=${token}`;
  await createWindow({
    url: url.toString(),
    origin: url.origin,
    onClose: guardWindowClose,
    onRendererExit: (reason, code) => crashReports?.exit('renderer', reason, code),
  });
}

// SIGTERM / SIGINT and the OS shutting down are not user questions: quit for real, daemon included.
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, quitNow);
powerMonitor.on('shutdown', confirmQuit);

app.whenReady().then(async () => {
  const dsn =
    app.isPackaged && typeof __DESKTOP_SENTRY_DSN__ === 'string' ? __DESKTOP_SENTRY_DSN__ : undefined;
  if (dsn) {
    crashReports = await desktopCrashReports(
      dsn,
      {
        version: appVersion,
        osName:
          ({ darwin: 'macOS', win32: 'Windows', linux: 'Linux' } as Record<string, string>)[
            process.platform
          ] ?? process.platform,
        osVersion: /^\d+(?:\.\d+){0,3}/.exec(process.getSystemVersion())?.[0] ?? 'unknown',
        arch: process.arch,
      },
      app.getPath('userData'),
    );
    if (crashReports.choice() !== undefined) {
      process.on('uncaughtExceptionMonitor', (error) => crashReports?.mainError(error, mainFiles));
      // Electron only prints these, so they never reach the monitor above.
      process.on('unhandledRejection', (reason) => {
        crashReports?.mainError(reason, mainFiles);
        console.error('Unhandled rejection:', reason);
      });
      crashReports.subscribe((generation) => send('desktop:crash-generation', generation));
    }
  }
  let crashPromptDismissed = false;
  const trusted = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    event.sender === currentWindow()?.webContents &&
    event.senderFrame?.parent === null &&
    isSameOrigin(event.senderFrame.url, `http://127.0.0.1:${port}`);
  ipcMain.on('desktop:crash-state', (event) => {
    const choice = crashReports?.choice();
    const state: CrashReportState | null =
      trusted(event) && crashReports && choice !== undefined
        ? { choice, generation: crashReports.generation(), dismissed: crashPromptDismissed }
        : null;
    event.returnValue = state;
  });
  ipcMain.on('desktop:crash-dismiss', (event) => {
    if (trusted(event) && crashReports?.choice() === null) crashPromptDismissed = true;
  });
  ipcMain.handle('desktop:crash-save', async (event, enabled: unknown) => {
    if (trusted(event) && typeof enabled === 'boolean') await crashReports?.saveChoice(enabled);
  });
  ipcMain.on('desktop:crash-error', (event, generation: unknown, error: unknown) => {
    if (trusted(event)) crashReports?.capture('renderer', generation, error, rendererFiles);
  });
  const appearance = await createAppearanceStore(app.getPath('userData'));
  registerIpc({ appVersion, appearance, quit: quitNow, menuSubscribe, setOverlayColors, updater });
  installMenu({
    settings: () => {
      showWindow();
      send('desktop:menu', { action: 'settings' } satisfies MenuEvent);
    },
    checkForUpdates: () => void updater.check(),
    quit: requestQuit,
  });
  try {
    const keepAwake = createKeepAwake(powerSaveBlocker, process.platform);
    const openAtLogin = createOpenAtLogin(app, { packaged: app.isPackaged, platform: process.platform });
    port = await startDaemon({
      token,
      version: appVersion,
      keepAwake,
      openAtLogin,
      crashReports,
      daemonFiles,
    });
  } catch (e) {
    crashReports?.mainError(e, mainFiles);
    dialog.showErrorBox(name, `Could not start: ${(e as Error).message}`);
    app.exit(1);
    return;
  }
  await openWindow();
  updater.start();
  app.on('browser-window-focus', updater.activity);
  powerMonitor.on('resume', updater.activity);
  app.on('activate', () => {
    if (!hasWindow()) void openWindow();
  });
});

app.on('second-instance', showWindow);

app.on('window-all-closed', () => app.quit());
app.on('before-quit', (e) => {
  if (!isQuitConfirmed()) {
    // Quit from the Dock menu or elsewhere: ask first (the window-close path handles itself).
    e.preventDefault();
    requestQuit();
    return;
  }
  crashReports?.setChoice(false);
  markQuitting();
  if (daemonStopped) return;
  e.preventDefault();
  if (daemonStopRequested) return;
  daemonStopRequested = true;
  void stopDaemon().finally(() => {
    daemonStopped = true;
    app.quit();
  });
});
