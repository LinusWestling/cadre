import { APP_NAME, describeCrashError } from '@aieditor/shared';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './design/tokens.css';
import './design/components.css';
import './design/app.css';
import './design/settings.css';
import './design/motion.css';
import './design/panes.css';
import './design/skins.css';
import { hasDesktopToken } from './api/client.ts';
import { OpenDesktopApp } from './shell/OpenDesktopApp.tsx';
import { Shell } from './shell/Shell.tsx';
import { StaleBuild } from './shell/StaleBuild.tsx';
import { AppProvider } from './state/app.tsx';
import { applyAppearance, readAppearance } from './state/appearance.ts';
import { desktop } from './state/desktop.ts';
import { watchSystemTheme } from './state/theme.ts';
import { shellKind, watchWindowControls } from './state/windowControls.ts';

document.title = APP_NAME;
// Pointer reveals have a physical origin. Shortcuts stay instant.
document.addEventListener(
  'keydown',
  () => {
    delete document.documentElement.dataset.pointer;
  },
  true,
);
document.addEventListener(
  'pointerdown',
  () => {
    document.documentElement.dataset.pointer = '';
  },
  true,
);
const shell = shellKind(desktop?.platform);
if (shell) document.documentElement.dataset.shell = shell;
const appearance = readAppearance();
applyAppearance(appearance);
// Windows and Linux: the native window buttons over the top bar follow the theme just applied.
watchWindowControls();
// Only a window with a desktop token (Electron, `npm run dev`) is the app. Phones use the iPhone app.
const desktopUi = hasDesktopToken();
watchSystemTheme();

function reportRendererCrash(error: unknown) {
  try {
    if (desktop?.crashReportingEnabled?.()) desktop.reportCrash?.(describeCrashError(error));
  } catch {
    // A report must not change how the window handles the error.
  }
}

if (desktop?.reportCrash) {
  window.addEventListener('error', (event) => reportRendererCrash(event.error));
  window.addEventListener('unhandledrejection', (event) => reportRendererCrash(event.reason));
}

createRoot(
  document.getElementById('root') as HTMLElement,
  desktop?.reportCrash
    ? {
        // React sends uncaught render errors to the window's error event. Boundaries handle their own.
        onCaughtError(error) {
          reportRendererCrash(error);
          console.error(error);
        },
      }
    : undefined,
).render(
  <StrictMode>
    {desktopUi ? (
      <AppProvider initialAppearance={appearance}>
        <Shell />
        <StaleBuild />
      </AppProvider>
    ) : (
      <OpenDesktopApp />
    )}
  </StrictMode>,
);
