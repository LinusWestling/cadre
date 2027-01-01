import type { CrashReportState } from '@aieditor/shared';
import { ipcMain } from 'electron';
import type { CrashFiles } from './crashEvent.ts';
import type { desktopCrashReports } from './crashReports.ts';
import { isSameOrigin } from './navigation.ts';

type DesktopCrashReports = Awaited<ReturnType<typeof desktopCrashReports>>;
type Sender = Pick<Electron.IpcMainEvent | Electron.IpcMainInvokeEvent, 'sender' | 'senderFrame'>;

/** The window's side of crash reports. Only the app's own page in the current window is listened to. */
export function registerCrashIpc(opts: {
  /** Undefined when this build has no reporting. */
  reports: DesktopCrashReports | undefined;
  window(): Electron.WebContents | undefined;
  origin(): string;
  files(): CrashFiles;
}): void {
  const { reports } = opts;
  // Until the app restarts: a reloaded window does not ask again.
  let dismissed = false;
  const trusted = ({ sender, senderFrame }: Sender) =>
    sender === opts.window() && senderFrame?.parent === null && isSameOrigin(senderFrame.url, opts.origin());

  ipcMain.on('desktop:crash-state', (event) => {
    const choice = reports?.choice();
    const state: CrashReportState | null =
      trusted(event) && reports && choice !== undefined
        ? { choice, generation: reports.generation(), dismissed }
        : null;
    event.returnValue = state;
  });
  ipcMain.on('desktop:crash-dismiss', (event) => {
    if (trusted(event) && reports?.choice() === null) dismissed = true;
  });
  ipcMain.handle('desktop:crash-save', async (event, enabled: unknown) => {
    if (!trusted(event) || typeof enabled !== 'boolean' || reports?.choice() === undefined) {
      throw new Error('Crash reporting is unavailable.');
    }
    await reports.saveChoice(enabled);
  });
  ipcMain.on('desktop:crash-error', (event, generation: unknown, error: unknown) => {
    if (trusted(event)) reports?.capture('renderer', generation, error, opts.files());
  });
}
