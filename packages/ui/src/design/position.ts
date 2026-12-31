/** Where floating boxes go inside the app window (`.win.app`), in its own coordinates. */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

const MARGIN = 8;

/** Below an anchor, left- or right-aligned to it, kept inside the host horizontally. */
export function belowAnchor(anchor: Box, host: Box, width: number, align: 'left' | 'right' = 'left') {
  const left = align === 'left' ? anchor.left - host.left : anchor.right - host.left - width;
  return {
    left: Math.max(MARGIN, Math.min(left, host.width - width - MARGIN)),
    top: anchor.bottom - host.top + 6,
  };
}

/**
 * A menu next to its anchor: below it when it fits (or below has more room), otherwise above it. Either way
 * `maxHeight` keeps it inside the host, and the menu scrolls instead of running off the window.
 */
export function nearAnchor(
  anchor: Box,
  host: Box,
  width: number,
  height: number,
  align: 'left' | 'right' = 'left',
): { left: number; top?: number; bottom?: number; maxHeight: number } {
  const { left, top } = belowAnchor(anchor, host, width, align);
  const below = host.height - top - MARGIN;
  const above = anchor.top - host.top - 6 - MARGIN;
  if (height <= below || below >= above) return { left, top, maxHeight: Math.max(below, 0) };
  return { left, bottom: host.bottom - anchor.top + 6, maxHeight: Math.max(above, 0) };
}

/** At a screen point (context menu), kept inside the host; `height` is the box's expected height. */
export function atPoint(x: number, y: number, host: Box, width: number, height: number) {
  return {
    left: Math.max(MARGIN, Math.min(x - host.left, host.width - width - MARGIN)),
    top: Math.max(MARGIN, Math.min(y - host.top, host.height - height)),
  };
}

/**
 * How tall a `Menu` is drawn: `.pop` padding and border, 32px rows 2px apart, a rule (`hr.d`) and a
 * 28px heading above each item that asks for one. Lets a menu opened near the bottom edge move up by its real height.
 */
export function menuHeight(items: number, dividers = 0, headings = 0): number {
  return 18 + items * 32 + Math.max(0, items - 1) * 2 + dividers * 11 + headings * 28;
}
