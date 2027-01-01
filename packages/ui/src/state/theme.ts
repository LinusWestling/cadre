import { APP_NAME, DEFAULT_DESKTOP_THEME, parseThemePref, type ThemePref } from '@aieditor/shared';

/** Legacy preference key. Fresh desktop profiles default to dark (D143). */
const KEY = `${APP_NAME}.theme`;
const media = () => window.matchMedia('(prefers-color-scheme: dark)');

export function getThemePref(fallback: ThemePref = DEFAULT_DESKTOP_THEME): ThemePref {
  try {
    return parseThemePref(localStorage.getItem(KEY), fallback);
  } catch {
    return fallback;
  }
}

export function applyTheme(pref: ThemePref): void {
  const resolved = pref === 'system' ? (media().matches ? 'dark' : 'light') : pref;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.pref = pref;
}

/** Re-apply when the OS theme changes while on "System". */
export function watchSystemTheme(): () => void {
  const m = media();
  const fn = () => {
    if (document.documentElement.dataset.pref === 'system') applyTheme('system');
  };
  m.addEventListener('change', fn);
  return () => m.removeEventListener('change', fn);
}

/** Painted canvases and native controls cannot inherit CSS token changes. */
export function observeTheme(root: HTMLElement, refresh: () => void) {
  const observer = new MutationObserver(refresh);
  observer.observe(root, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-skin', 'data-base', 'data-accent', 'style'],
  });
  return observer;
}
