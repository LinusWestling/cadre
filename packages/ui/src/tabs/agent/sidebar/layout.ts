import { APP_NAME } from '@aieditor/shared';

/* Which parents the user expanded, kept per session across restarts. */
export const EXPANDED_KEY = `${APP_NAME}.sessions.expanded`;
/** The stored list of expanded parents; anything unreadable is an empty set. */
export function parseExpanded(raw: string): Set<string> {
  try {
    const v = JSON.parse(raw) as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

/* Sidebar width: dragged by its right edge, kept between 240 and 520. */
export const SIDE_MIN = 240;
export const SIDE_MAX = 520;
export const SIDE_DEFAULT = 360;
export const WIDTH_KEY = `${APP_NAME}.sidebar.width`;
export const clampSide = (w: number) => Math.min(SIDE_MAX, Math.max(SIDE_MIN, Math.round(w)));
/** The stored width, clamped; missing, zero or garbage gives the default. */
export function parseSideWidth(raw: string): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? clampSide(n) : SIDE_DEFAULT;
}
