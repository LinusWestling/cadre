import { APP_NAME } from '@aieditor/shared';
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
import { PhoneApp } from './features/phone/PhoneApp.tsx';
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
// A window with a desktop token (Electron, `npm run dev`) is the desktop UI; everything else is the
// companion phone app (W5), which pairs and keeps its own device token.
const desktopUi = hasDesktopToken();
watchSystemTheme();

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <AppProvider initialAppearance={appearance}>
      {desktopUi ? <Shell /> : <PhoneApp />}
      {/* The PWA stays open for days: an update on the computer removes its lazy chunks too. */}
      <StaleBuild />
    </AppProvider>
  </StrictMode>,
);
