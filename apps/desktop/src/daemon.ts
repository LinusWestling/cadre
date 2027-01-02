import { appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_NAME, type ConnectVaultRequest, envVar, KEEP_ACCOUNT_ARG } from '@aieditor/shared';
import { app, dialog, safeStorage, utilityProcess } from 'electron';
import { vaultReply } from './connectVault.ts';
import type { CrashFiles } from './crashEvent.ts';
import type { CrashReporter } from './crashReports.ts';
import type { KeepAwake } from './keepAwake.ts';
import type { OpenAtLogin } from './loginItem.ts';
import { attachPreview } from './preview.ts';
import { shutdownProcess } from './shutdown.ts';
import { DaemonSupervisor, describeExitCode } from './supervisor.ts';
import { currentWindow } from './window.ts';

/**
 * The daemon utility process: fork, restart after a crash, and shutdown. This module is its only owner (D14):
 * quitting the app and an updater restart both stop it through here.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

let supervisor: DaemonSupervisor<Electron.UtilityProcess> | null = null;
let stopPromise: Promise<void> | null = null;
let keepAwake: KeepAwake | null = null;

// Daemon entry: the bundled file next to the app resources when packaged, the workspace build in dev.
function daemonEntry(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'daemon', 'daemon.mjs')
    : require.resolve('@aieditor/daemon');
}

const logFile = () => path.join(app.getPath('userData'), 'logs', 'daemon.log');

/** In the daemon's own log, in its format: next to what it did last. */
function logExit(line: string): void {
  try {
    appendFileSync(logFile(), `[${new Date().toISOString()}] error desktop: ${line}\n`, { mode: 0o600 });
  } catch {
    // No folder yet or a full disk: the dialog still says it.
  }
}

/** Forks the daemon and resolves with its loopback port once it reports ready. */
export function startDaemon(opts: {
  token: string;
  version: string;
  keepAwake: KeepAwake;
  openAtLogin: OpenAtLogin;
  crashReports?: CrashReporter;
  daemonFiles: CrashFiles;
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
  const fork = (port: number) => {
    const child = utilityProcess.fork(entry, app.isPackaged ? [KEEP_ACCOUNT_ARG] : [], {
      serviceName: `${APP_NAME}-daemon`,
      stdio: 'inherit',
      env: {
        ...childEnv,
        [envVar('DESKTOP_TOKEN')]: opts.token,
        [envVar('DATA_DIR')]: app.getPath('userData'),
        [envVar('UI_DIR')]: uiDir,
        [envVar('VERSION')]: opts.version,
        [envVar('PORT')]: String(port),
      },
    });
    attachPreview(child, currentWindow);
    const crash = opts.crashReports;
    const updateCrashGeneration = (generation: number) => {
      child.postMessage({ type: 'crash.consent', generation });
    };
    if (crash?.choice() !== undefined) {
      const unsubscribe = crash.subscribe(updateCrashGeneration);
      child.on('spawn', () => {
        try {
          updateCrashGeneration(crash.generation());
        } catch {
          // A disappearing utility process cannot acknowledge the choice.
        }
      });
      child.once('exit', unsubscribe);
    }
    child.on('message', (m: { type?: string; on?: boolean; generation?: unknown; error?: unknown }) => {
      if (m?.type === 'connect.vault') child.postMessage(vaultReply(safeStorage, m as ConnectVaultRequest));
      if (m?.type === 'keepAwake') opts.keepAwake.set(m.on === true);
      if (m?.type === 'crash.error') crash?.capture('daemon', m.generation, m.error, opts.daemonFiles);
      if (m?.type === 'openAtLogin') opts.openAtLogin.set(m.on === true);
    });
    // Released, not closed: a restarted daemon asks for it again.
    child.on('exit', () => opts.keepAwake.set(false));
    return child;
  };
  supervisor = new DaemonSupervisor({
    fork,
    log: logExit,
    onUnexpectedExit: (code) => opts.crashReports?.exit('daemon', 'unexpected-exit', code),
    gaveUp: (code) =>
      dialog.showErrorBox(
        APP_NAME,
        `The background service keeps stopping (code ${describeExitCode(code)}). Restart ${APP_NAME}.\n\nWhat it last did is in ${logFile()}`,
      ),
  });
  return supervisor.start();
}

/** The app is quitting: a daemon exit from here on is expected. */
export function markQuitting(): void {
  supervisor?.stop();
}

/** Ask the daemon to shut down, allowing async cleanup before the bounded kill. */
export function requestDaemonShutdown(): Promise<void> {
  supervisor?.stop();
  keepAwake?.close();
  if (!stopPromise) {
    const child = supervisor?.process;
    stopPromise = child ? shutdownProcess(child) : Promise.resolve();
  }
  return stopPromise;
}

/** App quit (D14): the same idempotent, bounded shutdown used by updater restart. */
export function stopDaemon(): Promise<void> {
  return requestDaemonShutdown();
}
