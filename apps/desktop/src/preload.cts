// Sandboxed preload (must be CommonJS). Exposes the smallest possible bridge; no Node APIs leak.
// Types only from @aieditor/shared: the import is erased, so the built preload requires nothing but electron.
import type {
  CrashError,
  CrashReportState,
  DesktopBridge,
  MenuEvent,
  ThemePref,
  TitleBarOverlayColors,
  UpdateEvent,
} from '@aieditor/shared';

const { contextBridge, ipcRenderer } = require('electron') as typeof import('electron');

type Off = () => void;

const crash = ipcRenderer.sendSync('desktop:crash-state') as CrashReportState | null;
let crashGeneration = crash?.generation ?? 0;
if (crash)
  ipcRenderer.on('desktop:crash-generation', (_event, generation: number) => {
    crashGeneration = generation;
  });

const bridge = {
  platform: process.platform,
  appVersion: ipcRenderer.sendSync('desktop:appVersion') as string,
  ...(crash && {
    crashReportChoice: crash.choice,
    crashReportPromptDismissed: crash.dismissed,
    dismissCrashReportPrompt: (): void => ipcRenderer.send('desktop:crash-dismiss'),
    async saveCrashReportChoice(enabled: boolean): Promise<void> {
      // Drop locally at once, even before main acknowledges the change.
      if (!enabled) crashGeneration = 0;
      await ipcRenderer.invoke('desktop:crash-save', enabled);
    },
    crashReportingEnabled: (): boolean => crashGeneration > 0,
    reportCrash: (error: CrashError): void => {
      if (crashGeneration) ipcRenderer.send('desktop:crash-error', crashGeneration, error);
    },
  }),
  defaultTheme: ipcRenderer.sendSync('desktop:defaultTheme') as ThemePref,
  readAppearance: (): string | null => ipcRenderer.sendSync('desktop:readAppearance'),
  saveAppearance: (json: string): Promise<void> => ipcRenderer.invoke('desktop:saveAppearance', json),
  pickFolder: (purpose?: 'worktrees'): Promise<string | null> =>
    ipcRenderer.invoke('desktop:pickFolder', purpose),
  /** The real quit. Call it only after the UI's own confirm; main asks the UI first via `onMenu({action:'quit'})`. */
  quit: (): void => ipcRenderer.send('desktop:quit'),
  openPath: (p: string): Promise<void> => ipcRenderer.invoke('desktop:openPath', p),
  openInBrowser: (url: string): Promise<boolean> => ipcRenderer.invoke('desktop:openInBrowser', url),
  comeForward: (): void => ipcRenderer.send('desktop:comeForward'),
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
