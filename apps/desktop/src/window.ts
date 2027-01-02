import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_NAME } from '@aieditor/shared';
import { app, BrowserWindow, Menu, nativeTheme, shell } from 'electron';
import {
  hasControlsOverlay,
  LIGHT_WINDOW_BACKGROUND,
  parseOverlayColors,
  WINDOW_BACKGROUND,
  windowChrome,
} from './chrome.ts';
import { bringForward } from './forward.ts';
import { isSameOrigin } from './navigation.ts';
import { observePreview } from './previewFeedback.ts';
import { createWindowRecovery } from './windowRecovery.ts';

/**
 * The app window: creation, navigation policy, context menu, and whether the renderer can answer a
 * question right now (loaded, responsive, subscribed to menu events). This module owns `win`.
 */
const here = path.dirname(fileURLToPath(import.meta.url));

let win: BrowserWindow | null = null;
let uiReady = false;
let uiUnresponsive = false;
let menuSubscribers = 0;

// Where the window has no title bar and no top bar of ours either, the page itself moves the window.
const errorPageDrag = hasControlsOverlay(process.platform) ? ';-webkit-app-region:drag' : '';
const loadErrorPage = `data:text/html;charset=utf-8,${encodeURIComponent(
  `<!doctype html><title>${APP_NAME}</title><body style="font:16px system-ui;background:${WINDOW_BACKGROUND};color:#eee;display:grid;place-content:center;height:100vh;margin:0${errorPageDrag}"><h1>Could not load ${APP_NAME}</h1><p>The background service did not return the app UI. Restart ${APP_NAME} to try again.</p></body>`,
)}`;

export interface WindowOptions {
  /** The UI URL to load (the token rides in its fragment). */
  url: string;
  /** The daemon origin: the only place the window may navigate to. */
  origin: string;
  /** The close button was pressed. Call `preventDefault` to keep the window. */
  onClose(e: Electron.Event): void;
  onRendererExit(reason: string, code: number): void;
}

export const hasWindow = (): boolean => !!win && !win.isDestroyed();

/** The window, when it exists (dialogs attach to it). */
export const currentWindow = (): BrowserWindow | null => (hasWindow() ? win : null);

/** The renderer is loaded, responsive and listening for menu events: it can show the quit modal. */
export const uiCanAnswer = (): boolean => uiReady && !uiUnresponsive && menuSubscribers > 0;

/** `desktop:menu-subscribe`: the renderer added (+1) or removed (-1) an `onMenu` listener. */
export function menuSubscribe(delta: number): void {
  menuSubscribers = Math.max(0, menuSubscribers + (delta > 0 ? 1 : -1));
}

export function send(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, payload);
}

export function showWindow(): void {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** `desktop:comeForward`: something the person waits for elsewhere has arrived here. */
export function comeForward(): void {
  const window = currentWindow();
  if (window) bringForward(window, app, process.platform);
}

/**
 * `desktop:titleBarOverlay`: the UI's theme changed, so the native window buttons over its top bar take
 * the new colours. Windows and Linux only: macOS has traffic lights and no such call.
 */
export function setOverlayColors(payload: unknown): void {
  const colors = parseOverlayColors(payload);
  if (!colors || !win || win.isDestroyed() || !hasControlsOverlay(process.platform)) return;
  try {
    win.setTitleBarOverlay(colors);
  } catch (error) {
    console.error('Could not recolour the window buttons:', error);
  }
}

export async function createWindow(opts: WindowOptions): Promise<void> {
  const dark = nativeTheme.shouldUseDarkColors;
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    title: APP_NAME,
    show: false,
    backgroundColor: dark ? WINDOW_BACKGROUND : LIGHT_WINDOW_BACKGROUND,
    ...windowChrome(process.platform, dark),
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  win = window;
  window.once('ready-to-show', () => window.show());
  uiReady = false;
  uiUnresponsive = false;
  menuSubscribers = 0;
  window.webContents.on('did-start-loading', () => {
    uiReady = false;
    menuSubscribers = 0; // the renderer resubscribes after a reload
  });
  window.webContents.on('did-finish-load', () => {
    uiReady = true;
  });
  const recover = createWindowRecovery();
  window.webContents.on('render-process-gone', (_e, { reason, exitCode }) => {
    uiReady = false;
    uiUnresponsive = false;
    menuSubscribers = 0;
    console.error(`The window's process ended (${reason}, ${exitCode})`);
    opts.onRendererExit(reason, exitCode);
    const next = recover(reason);
    // After this event: Chromium is still taking the old process down while it runs.
    if (next !== 'ignore')
      setImmediate(() => void load(window, next === 'reload' ? opts.url : loadErrorPage));
  });
  window.on('unresponsive', () => {
    uiUnresponsive = true;
  });
  window.on('responsive', () => {
    uiUnresponsive = false;
  });
  window.on('close', opts.onClose);
  observePreview(window.webContents);
  installNavigationPolicy(window.webContents, opts.origin);
  installContextMenu(window.webContents);
  window.on('closed', () => {
    if (win === window) win = null;
  });
  await load(window, opts.url);
}

/** Load the UI, or say that it could not be loaded. */
async function load(window: BrowserWindow, url: string): Promise<void> {
  if (window.isDestroyed()) return;
  try {
    await window.loadURL(url);
  } catch (error) {
    console.error('Could not load the app UI:', error);
    if (window.isDestroyed()) return;
    try {
      await window.loadURL(loadErrorPage);
    } catch (fallbackError) {
      console.error('Could not load the error page:', fallbackError);
    }
    if (!window.isDestroyed()) window.show();
  }
}

/** Never navigate the app window away from the daemon origin; open links in the browser. */
function installNavigationPolicy(wc: Electron.WebContents, origin: string): void {
  wc.on('will-navigate', (e, url) => {
    if (!isSameOrigin(url, origin)) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

/** Electron has no default context menu: images (copy / save) and text fields (cut, copy, paste). */
function installContextMenu(wc: Electron.WebContents): void {
  wc.on('context-menu', (_e, params) => {
    const items: Electron.MenuItemConstructorOptions[] = [];
    if (params.mediaType === 'image' && params.srcURL) {
      items.push(
        { label: 'Copy Image', click: () => wc.copyImageAt(params.x, params.y) },
        { label: 'Save Image As…', click: () => wc.downloadURL(params.srcURL) },
      );
    } else if (params.isEditable) {
      items.push(
        { role: 'cut', enabled: params.editFlags.canCut },
        { role: 'copy', enabled: params.editFlags.canCopy },
        { role: 'paste', enabled: params.editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll' },
      );
    } else if (params.selectionText) {
      items.push({ role: 'copy' }, { type: 'separator' }, { role: 'selectAll' });
    }
    if (items.length) Menu.buildFromTemplate(items).popup();
  });
}
