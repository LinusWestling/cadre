import { describeCrashError, type KeepAwakeMessage, type OpenAtLoginMessage } from '@aieditor/shared';
import { configFromEnv, isPackaged } from './core/config.ts';
import { createLogger, daemonLogFile, describeError } from './core/log.ts';
import { adoptShellPath } from './core/shellPath.ts';
import { startDaemon } from './daemon.ts';
import { accountDeps } from './modules/account/index.ts';
import { connectVault } from './modules/remote/index.ts';
import { previewPort } from './previewPort.ts';

/**
 * Entry point. Started by the Electron shell as a utility process (D14: it lives exactly as
 * long as the app), or by `npm run dev` / `npm run serve` for development.
 */
interface ParentPort {
  postMessage(msg: unknown): void;
  on(ev: 'message', cb: (e: { data: unknown }) => void): void;
}
const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort;
let crashGeneration = 0;
parentPort?.on('message', ({ data }) => {
  const message = data as { type?: string; generation?: number } | null;
  if (message?.type === 'crash.consent') crashGeneration = message.generation ?? 0;
});
function reportCrash(error: unknown): void {
  if (!crashGeneration) return;
  try {
    parentPort?.postMessage({
      type: 'crash.error',
      generation: crashGeneration,
      error: describeCrashError(error),
    });
  } catch {
    // The parent may have already stopped.
  }
}

// An installed app is not started from a shell: take the user's PATH before anything looks for a CLI.
if (isPackaged()) await adoptShellPath();

const config = configFromEnv(process.argv);

// One stray error must not take every agent down with it: Node ends the process on an unhandled rejection
// or exception, and the daemon is the parent of all agent CLIs. It is written to the log and the daemon goes on.
const crashLog = createLogger('daemon', config.quiet, daemonLogFile(config.dataDir));
process.on('unhandledRejection', (reason) => {
  reportCrash(reason);
  crashLog.error('unhandled rejection (the daemon keeps running)', describeError(reason));
});
process.on('uncaughtException', (error) => {
  reportCrash(error);
  crashLog.error('uncaught exception (the daemon keeps running)', describeError(error));
});
const daemon = await startDaemon(config, {
  // Only Electron can seal the account. A daemon started without it has no Connect.
  connect: parentPort ? { vault: connectVault(parentPort, config.dataDir) } : undefined,
  account: parentPort ? accountDeps(parentPort, process.argv) : undefined,
  preview: parentPort ? previewPort(parentPort) : undefined,
  keepAwake: (on) => parentPort?.postMessage({ type: 'keepAwake', on } satisfies KeepAwakeMessage),
  openAtLogin: (on) => parentPort?.postMessage({ type: 'openAtLogin', on } satisfies OpenAtLoginMessage),
}).catch((error: unknown) => {
  // Nothing runs yet, so there is nothing to keep alive: whoever started the daemon must see that it failed.
  reportCrash(error);
  crashLog.error('the daemon could not start', describeError(error));
  process.exit(1);
});

if (parentPort) {
  parentPort.postMessage({ type: 'ready', port: daemon.port });
  parentPort.on('message', async (e) => {
    if ((e.data as { type?: string })?.type === 'shutdown') {
      await daemon.stop();
      process.exit(0);
    }
  });
} else if (process.argv.includes('--open-url') || config.dev) {
  // The token travels in the URL fragment (never sent to the server, stripped by the UI on load).
  console.log(`\n  UI: ${daemon.url}/#token=${config.desktopToken}\n`);
}

const shutdown = async () => {
  await daemon.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
