import { app, Menu, type MenuItemConstructorOptions } from 'electron';

export interface MenuActions {
  settings(): void;
  checkForUpdates(): void;
  quit(): void;
}

/**
 * Application menu. Every visible name is the installed app's own (D20, D140).
 * Windows and Linux: the window has no title bar (chrome.ts), so this menu is never drawn there and Alt
 * does not bring it up. It is still installed for its accelerators (Settings, Quit, zoom, the edit roles):
 * Electron registers those with the window whether or not a menu bar exists. Everything in it must also
 * be reachable in the UI (profile menu: Settings, Check for updates, Quit).
 */
export function installMenu(a: MenuActions): void {
  const mac = process.platform === 'darwin';
  const settings: MenuItemConstructorOptions = {
    label: mac ? 'Settings…' : 'Settings',
    accelerator: 'CmdOrCtrl+,',
    click: a.settings,
  };
  const updates: MenuItemConstructorOptions = { label: 'Check for Updates…', click: a.checkForUpdates };
  const quit: MenuItemConstructorOptions = {
    label: mac ? `Quit ${app.name}` : 'Quit',
    accelerator: 'CmdOrCtrl+Q',
    click: a.quit,
  };
  const view: MenuItemConstructorOptions = {
    role: 'viewMenu',
    // Reload / DevTools only in unpackaged builds.
    ...(app.isPackaged
      ? {
          submenu: [
            { role: 'resetZoom' },
            { role: 'zoomIn' },
            { role: 'zoomOut' },
            { type: 'separator' },
            { role: 'togglefullscreen' },
          ],
        }
      : {}),
  };
  const template: MenuItemConstructorOptions[] = mac
    ? [
        {
          label: app.name,
          submenu: [
            { role: 'about' },
            updates,
            { type: 'separator' },
            settings,
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            quit,
          ],
        },
        { role: 'editMenu' },
        view,
        { role: 'windowMenu' },
      ]
    : [
        { label: 'File', submenu: [settings, { type: 'separator' }, quit] },
        { role: 'editMenu' },
        view,
        // Not the stock windowMenu: its Close (Ctrl+W) closes the only window, which quits the app,
        // and Ctrl+W reads as "close this session / tab" to most people.
        { label: 'Window', submenu: [{ role: 'minimize' }] },
        { label: 'Help', submenu: [updates] },
      ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
