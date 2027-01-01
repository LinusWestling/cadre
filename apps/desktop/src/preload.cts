// Sandboxed preload (must be CommonJS). Exposes the smallest possible bridge; no Node APIs leak.
// Types only from @aieditor/shared: the import is erased, so the built preload requires nothing but electron.
import type { DesktopBridge, MenuEvent, TitleBarOverlayColors, UpdateEvent } from '@aieditor/shared';

const { contextBridge, ipcRenderer } = require('electron') as typeof import('electron');

type Off = () => void;

const bridge = {
  platform: process.platform,
  appVersion: ipcRenderer.sendSync('desktop:appVersion') as string,
  readAppearance: (): string | null => ipcRenderer.sendSync('desktop:readAppearance'),
  saveAppearance: (json: string): Promise<void> => ipcRenderer.invoke('desktop:saveAppearance', json),
  pickFolder: (purpose?: 'worktrees'): Promise<string | null> =>
    ipcRenderer.invoke('desktop:pickFolder', purpose),
  /** The real quit. Call it only after the UI's own confirm; main asks the UI first via `onMenu({action:'quit'})`. */
  quit: (): void => ipcRenderer.send('desktop:quit'),
  openPath: (p: string): Promise<void> => ipcRenderer.invoke('desktop:openPath', p),
  revealPath: (p: string): Promise<void> => ipcRenderer.invoke('desktop:revealPath', p),
  checkForUpdates: (): Promise<void> => ipcRenderer.invoke('desktop:checkForUpdates'),
  restartForUpdate: (): void => ipcRenderer.send('desktop:restartForUpdate'),
  /** Replays the current state once, then every change. Returns the unsubscribe function. */
  onUpdate: (cb: (e: UpdateEvent) => void): Off => {
    // Mirror updateReplay.ts: the self-contained preload cannot require a companion module.
    let active = true;
    let liveArrived = false;
    const h = (_: unknown, e: UpdateEvent) => {
      if (!active) return;
      liveArrived = true;
      cb(e);
    };
    ipcRenderer.on('desktop:update', h);
    void ipcRenderer.invoke('desktop:updateState').then((s: UpdateEvent) => {
      if (active && !liveArrived && s.state !== 'none') cb(s);
    });
    return () => {
      active = false;
      ipcRenderer.removeListener('desktop:update', h);
    };
  },
  /**
   * Menu actions. Main only asks the UI about quitting while at least one listener is subscribed
   * (otherwise it quits at once), so a subscriber must handle `{action:'quit'}`.
   */
  onMenu: (cb: (e: MenuEvent) => void): Off => {
    const h = (_: unknown, e: MenuEvent) => cb(e);
    ipcRenderer.on('desktop:menu', h);
    ipcRenderer.send('desktop:menu-subscribe', 1);
    return () => {
      ipcRenderer.removeListener('desktop:menu', h);
      ipcRenderer.send('desktop:menu-subscribe', -1);
    };
  },
  /** Colours for the native window buttons (Windows, Linux). Main checks them; macOS ignores the call. */
  setTitleBarOverlay: (colors: TitleBarOverlayColors): void =>
    ipcRenderer.send('desktop:titleBarOverlay', colors),
} satisfies DesktopBridge;

contextBridge.exposeInMainWorld('desktopBridge', bridge);
