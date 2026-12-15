import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_NAME, envVar } from '@aieditor/shared';
import { app, dialog, utilityProcess } from 'electron';
import type { KeepAwake } from './keepAwake.ts';
import type { OpenAtLogin } from './loginItem.ts';
import { shutdownProcess } from './shutdown.ts';

/**
 * The daemon utility process: fork, ready handshake and shutdown. This module is its only owner (D14):
 * quitting the app and an updater restart both stop it through here.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

let daemon: Electron.UtilityProcess | null = null;
let port = 0;
/** Set once the app is on its way out: the daemon exiting is then expected, not an error. */
let quitting = false;
let stopPromise: Promise<void> | null = null;
let keepAwake: KeepAwake | null = null;

// Daemon entry: the bundled file next to the app resources when packaged, the workspace build in dev.
function daemonEntry(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'daemon', 'daemon.mjs')
    : require.resolve('@aieditor/daemon');
}

/** Forks the daemon and resolves with its loopback port once it reports ready. */
export function startDaemon(opts: {
  token: string;
  version: string;
  keepAwake: KeepAwake;
  openAtLogin: OpenAtLogin;
}): Promise<number> {
  keepAwake = opts.keepAwake;
  const entry = daemonEntry();
  const uiDir = app.isPackaged
    ? path.join(process.resourcesPath, 'ui')
    : path.resolve(here, '../../../packages/ui/dist');
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  if (app.isPackaged) {
    // The daemon refuses mock agents when it knows it is packaged (resolveLaunch); never let env undo that.
    // The fake remote providers (W5) are dev/QA only as well: a release must never pretend Tailscale is on.
    childEnv[envVar('PACKAGED')] = '1';
    delete childEnv[envVar('MOCK_AGENTS')];
    delete childEnv[envVar('MOCK_REMOTE')];
  }
  daemon = utilityProcess.fork(entry, [], {
    serviceName: `${APP_NAME}-daemon`,
    stdio: 'inherit',
    env: {
      ...childEnv,
      [envVar('DESKTOP_TOKEN')]: opts.token,
      [envVar('DATA_DIR')]: app.getPath('userData'),
      [envVar('UI_DIR')]: uiDir,
      [envVar('VERSION')]: opts.version,
      [envVar('PORT')]: '0',
    },
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('daemon did not start in 15 s')), 15_000);
    daemon?.on('message', (m: { type?: string; port?: number; on?: boolean }) => {
      if (m?.type === 'keepAwake') opts.keepAwake.set(m.on === true);
      if (m?.type === 'openAtLogin') opts.openAtLogin.set(m.on === true);
      if (m?.type === 'ready' && m.port) {
        clearTimeout(timer);
        port = m.port;
        resolve(m.port);
      }
    });
    daemon?.on('exit', (code) => {
      clearTimeout(timer);
      daemon = null;
      opts.keepAwake.close();
      if (quitting) return;
      if (!app.isReady() || port === 0) reject(new Error(`daemon exited with ${code}`));
      else
        dialog.showErrorBox(
          APP_NAME,
          `The background service stopped (code ${code}). Restart ${APP_NAME}.\n\nWhat it last did is in ${path.join(app.getPath('userData'), 'logs', 'daemon.log')}`,
        );
    });
  });
}

/** The app is quitting: a daemon exit from here on is expected. */
export function markQuitting(): void {
  quitting = true;
}

/** Ask the daemon to shut down, allowing async cleanup before the bounded kill. */
export function requestDaemonShutdown(): Promise<void> {
  quitting = true;
  keepAwake?.close();
  if (!stopPromise) {
    const child = daemon;
    stopPromise = child
      ? shutdownProcess(child).finally(() => {
          if (daemon === child) daemon = null;
        })
      : Promise.resolve();
  }
  return stopPromise;
}

/** App quit (D14): the same idempotent, bounded shutdown used by updater restart. */
export function stopDaemon(): Promise<void> {
  return requestDaemonShutdown();
}
