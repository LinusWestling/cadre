import type { CrashError } from './crashReport.ts';
import type { ThemePref } from './system.ts';

/**
 * The contract between the Electron preload (`window.desktopBridge`) and the UI. Types only, free of Electron:
 * the sandboxed preload imports them with `import type`. The bridge is absent in a browser and on the phone.
 * `KeepAwakeMessage` is the one daemon → main message, which does not pass through the bridge.
 */

/** One GitHub release's Markdown notes, retained separately so the UI can show every upgraded version. */
export interface UpdateReleaseNotes {
  version: string;
  note: string;
}

/** Sent to the UI through `DesktopBridge.onUpdate`. */
export interface UpdateEvent {
  /** `off`: this build never checks (development or local build, no feed): `reason` says why. */
  state: 'none' | 'checking' | 'available' | 'downloaded' | 'error' | 'off' | 'store';
  /** With `off`: why this build does not check for updates. */
  reason?: string;
  version?: string;
  notes?: UpdateReleaseNotes[];
  error?: string;
  /** Set on an error: the page to download the latest build from by hand. */
  releasesUrl?: string;
  /** With `store`, waiting for Windows consent or installation. With `downloaded`, restarting. */
  installing?: boolean;
  /** A newer release being downloaded before the requested restart. */
  gettingVersion?: string;
  /** With `downloaded`: why the last install failed. Nothing was stopped; it can be tried again. */
  installError?: string;
}

/** `quit`: the user asked to quit (Quit item, window close): show the confirm modal, then call `quit()`. */
export interface MenuEvent {
  action: 'settings' | 'quit';
}

/**
 * Colours of the native window buttons drawn over the top bar on Windows and Linux, as hex
 * (`#rrggbb` or `#rrggbbaa`): `color` behind them, `symbolColor` for the minimize / maximize / close glyphs.
 */
export interface TitleBarOverlayColors {
  color: string;
  symbolColor: string;
}

/** Main to the sandboxed preload. The reporting generation stays in the preload. */
export interface CrashReportState {
  choice: boolean | null;
  generation: number;
  dismissed: boolean;
}

export interface DesktopBridge {
  /** Node's `process.platform`: 'darwin', 'win32', 'linux', … */
  platform: string;
  appVersion: string;
  /** Undefined when this build has no reporting, null until the person answers. */
  crashReportChoice?: boolean | null;
  crashReportPromptDismissed?: boolean;
  dismissCrashReportPrompt?(): void;
  saveCrashReportChoice?(enabled: boolean): Promise<void>;
  crashReportingEnabled?(): boolean;
  reportCrash?(error: CrashError): void;
  /** Startup preference when no appearance has been saved on this computer. */
  defaultTheme?: ThemePref;
  /** Latest successfully saved appearance, or null if unavailable. The UI validates its schema. */
  readAppearance(): string | null;
  /** Accepts a JSON object of at most 4 KiB (UTF-8). Rejects invalid input and failed writes. */
  saveAppearance(json: string): Promise<void>;
  pickFolder(purpose?: 'worktrees'): Promise<string | null>;
  /** The real quit. Call it only after the UI's own confirm; main asks the UI first via `onMenu`. */
  quit(): void;
  /** Open a file with the OS default app. */
  openPath(absPath: string): Promise<void>;
  /** Opens an https page in the person's browser. False: it was not one, or the system could not open it. */
  openInBrowser(url: string): Promise<boolean>;
  /** Brings the window to the front. If the system keeps it back, its icon asks for attention, once. */
  comeForward(): void;
  /** Show a file in the file manager. */
  revealPath(absPath: string): Promise<void>;
  checkForUpdates(): Promise<void>;
  restartForUpdate(): void;
  /** Replays the current state once, then every change. Returns the unsubscribe function. */
  onUpdate(cb: (e: UpdateEvent) => void): () => void;
  /**
   * Menu actions. Main only asks the UI about quitting while at least one listener is subscribed
   * (otherwise it quits at once), so a subscriber must handle `{action:'quit'}`. Returns the unsubscribe function.
   */
  onMenu(cb: (e: MenuEvent) => void): () => void;
  /** Recolour the native window buttons to the UI's theme. Does nothing on macOS (traffic lights). */
  setTitleBarOverlay(colors: TitleBarOverlayColors): void;
}

/**
 * Daemon → Electron main over the utility-process port (never through the renderer): whether the
 * computer must stay awake. True while remote access is starting or on (D47).
 */
export interface KeepAwakeMessage {
  type: 'keepAwake';
  on: boolean;
}

/**
 * Daemon → Electron main, the same way: whether the app opens when the user logs in to the computer.
 * True while remote access is switched on and the user has not turned this off (D78).
 */
export interface OpenAtLoginMessage {
  type: 'openAtLogin';
  on: boolean;
}

/** Electron main → daemon, as an argument: this is the installed app, so the account is kept on disk. Otherwise in memory. */
export const KEEP_ACCOUNT_ARG = '--keep-account';

/** Utility process to Electron main only. Never available through preload or RPC. */
export type ConnectVaultRequest = {
  type: 'connect.vault';
  id: string;
  operation: 'seal' | 'open';
  /** What is sealed. Missing: the Connect record. One kind never opens as the other. */
  record?: 'account';
  value: string;
};
export type ConnectVaultReply = { type: 'connect.vault.reply'; id: string; value: string | null };
