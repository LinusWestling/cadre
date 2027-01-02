import { stat } from 'node:fs/promises';
import path from 'node:path';
import { dialog, ipcMain, shell } from 'electron';
import type { AppearanceStore } from './appearance.ts';
import { isHttps } from './navigation.ts';
import type { Updater } from './updater.ts';

/**
 * Main-process side of the preload bridge (`DesktopBridge` in @aieditor/shared). Channel names here
 * and in preload.cts must match.
 */
export interface IpcDeps {
  appVersion: string;
  appearance: AppearanceStore;
  quit(): void;
  comeForward(): void;
  menuSubscribe(delta: number): void;
  /** The UI's colours for the native window buttons. Untrusted: the receiver checks it. */
  setOverlayColors(payload: unknown): void;
  updater: Updater;
}

// Open / reveal a file the UI shows (W6 preview). Only existing regular files, never anything that would run.
const RUNNABLE =
  /\.(app|command|sh|bash|zsh|bat|cmd|exe|msi|scr|ps1|jar|scpt|workflow|appimage|desktop|lnk|vbs|terminal|tool|fileloc|inetloc|com|pif|cpl|msc|msp|reg|hta|jse|vbe|wsf|wsh)$/i;
/** Source files that Windows hands to an interpreter instead of an editor. */
const RUNNABLE_ON_WINDOWS = /\.(js|py|pyw)$/i;

function wouldRun(file: string): boolean {
  if (process.platform !== 'win32') return RUNNABLE.test(file);
  // Windows ignores trailing dots and spaces: `a.exe.` is `a.exe`.
  const name = file.replace(/[. ]+$/, '');
  return RUNNABLE.test(name) || RUNNABLE_ON_WINDOWS.test(name);
}

async function usableFile(p: unknown): Promise<string | null> {
  if (typeof p !== 'string' || !path.isAbsolute(p)) return null;
  try {
    return (await stat(p)).isFile() ? p : null;
  } catch {
    return null;
  }
}

export function registerIpc(d: IpcDeps): void {
  ipcMain.handle('desktop:pickFolder', async (_e, purpose: unknown) => {
    const r = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: purpose === 'worktrees' ? 'Choose worktree folder' : 'Open repository',
    });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  ipcMain.handle('desktop:openPath', async (_e, p: unknown) => {
    const f = await usableFile(p);
    if (f && !wouldRun(f)) await shell.openPath(f);
  });
  ipcMain.handle('desktop:revealPath', async (_e, p: unknown) => {
    const f = await usableFile(p);
    if (f) shell.showItemInFolder(f);
  });
  ipcMain.handle('desktop:openInBrowser', async (_e, url: unknown) => {
    if (typeof url !== 'string' || !isHttps(url)) return false;
    return shell.openExternal(url).then(
      () => true,
      () => false,
    );
  });
  ipcMain.on('desktop:comeForward', () => d.comeForward());
  ipcMain.on('desktop:quit', d.quit);
  ipcMain.on('desktop:appVersion', (e) => {
    e.returnValue = d.appVersion;
  });
  ipcMain.on('desktop:defaultTheme', (e) => {
    e.returnValue = d.appearance.defaultTheme;
  });
  ipcMain.on('desktop:readAppearance', (e) => {
    e.returnValue = d.appearance.readAppearance();
  });
  ipcMain.handle('desktop:saveAppearance', (_e, json: unknown) => d.appearance.saveAppearance(json));
  ipcMain.on('desktop:menu-subscribe', (_e, delta: number) => d.menuSubscribe(delta));
  ipcMain.on('desktop:titleBarOverlay', (_e, colors: unknown) => d.setOverlayColors(colors));
  ipcMain.handle('desktop:checkForUpdates', () => d.updater.check());
  ipcMain.handle('desktop:updateState', () => d.updater.state());
  ipcMain.on('desktop:restartForUpdate', () => d.updater.restart());
}
