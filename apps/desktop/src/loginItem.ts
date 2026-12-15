/**
 * Whether the app opens when the user logs in to the computer (D78), driven by the daemon's `openAtLogin`
 * messages: on while remote access is switched on, so a restarted computer is reachable from the phone
 * again once its user is logged in. Only an installed app registers itself (a checkout would register
 * the bare Electron binary), and only where Electron supports it (macOS, Windows).
 */
export interface LoginItems {
  getLoginItemSettings(): { openAtLogin: boolean };
  setLoginItemSettings(settings: { openAtLogin: boolean }): void;
}

export interface OpenAtLogin {
  set(on: boolean): void;
}

export function createOpenAtLogin(
  app: LoginItems,
  opts: { packaged: boolean; platform: NodeJS.Platform },
): OpenAtLogin {
  const supported = opts.packaged && (opts.platform === 'darwin' || opts.platform === 'win32');
  return {
    set(on) {
      if (!supported) return;
      try {
        // Asked first: registering again what is already registered makes macOS show its notice again.
        if (app.getLoginItemSettings().openAtLogin === on) return;
        app.setLoginItemSettings({ openAtLogin: on });
      } catch (e) {
        console.error('Could not change the login item:', e);
      }
    },
  };
}
