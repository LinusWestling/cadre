import { APP_NAME, type ThemePref } from '@aieditor/shared';

/** D29: Dark glass = dark, Spatial light = light. Follows the OS unless overridden. */
const KEY = `${APP_NAME}.theme`;
const media = () => window.matchMedia('(prefers-color-scheme: dark)');

export function getThemePref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'dark' || v === 'light' ? v : 'system';
  } catch {
    return 'system';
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
