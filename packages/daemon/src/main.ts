import { envVar, type KeepAwakeMessage } from '@aieditor/shared';
import { configFromEnv, isPackaged } from './core/config.ts';
import { adoptShellPath } from './core/shellPath.ts';
import { startDaemon } from './daemon.ts';

/**
 * Entry point. Started by the Electron shell as a utility process (D14: it lives exactly as
 * long as the app), or by `npm run dev` / `npm run serve` for development.
 */
interface ParentPort {
  postMessage(msg: unknown): void;
  on(ev: 'message', cb: (e: { data: unknown }) => void): void;
}
const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort;

// The desktop credential is for the UI connection. Keep it out of every child process environment.
const desktopTokenKey = envVar('DESKTOP_TOKEN');
const desktopToken = process.env[desktopTokenKey];
delete process.env[desktopTokenKey];

// An installed app is not started from a shell: take the user's PATH before anything looks for a CLI.
if (isPackaged()) await adoptShellPath();

const config = configFromEnv(process.argv, { ...process.env, [desktopTokenKey]: desktopToken });
const daemon = await startDaemon(config, {
  keepAwake: (on) => parentPort?.postMessage({ type: 'keepAwake', on } satisfies KeepAwakeMessage),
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
