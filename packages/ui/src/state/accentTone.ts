/**
 * The accent colour for a hue picked on the slider. The slider shows an HSL rainbow, so the hue is an HSL
 * hue: red at 0, green at 120, blue at 240. Tokens are written in OKLCH, whose hue wheel is a different one
 * (OKLCH 0 is pink, 120 is yellow-green), so the hue is converted, and each theme gets the strongest colour
 * the screen can show at a lightness that still reads on its background. Pure.
 */
export interface AccentTone {
  /** OKLCH hue of the picked colour. */
  h: number;
  /** Lightness and chroma of the accent on the dark theme, on the light theme, and of accent text on dark. */
  dark: Tone;
  light: Tone;
  text: Tone;
}
export interface Tone {
  l: number;
  c: number;
}

const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** sRGB (0..1) to OKLCH. */
function oklch(r: number, g: number, b: number): { l: number; c: number; h: number } {
  const [lr, lg, lb] = [linear(r), linear(g), linear(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    c: Math.hypot(a, bb),
    h: (Math.atan2(bb, a) * 180) / Math.PI,
  };
}

/** Linear sRGB of an OKLCH colour (may be outside 0..1). */
function linearRgb(l: number, c: number, h: number): [number, number, number] {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const l3 = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m3 = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s3 = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
    -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
    -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3,
  ];
}

/** Text on the accent in the dark theme (`--ac-ink` in tokens.css): lightness and chroma. */
export const DARK_INK = { l: 0.2, c: 0.04 };

/** WCAG contrast ratio of two OKLCH colours of hue `h`. */
export function contrast(a: Tone, b: Tone, h: number): number {
  const lum = (t: Tone) => {
    const [r, g, bl] = linearRgb(t.l, t.c, h).map((v) => Math.min(1, Math.max(0, v))) as [
      number,
      number,
      number,
    ];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Is this OKLCH colour inside sRGB? */
function displayable(l: number, c: number, h: number): boolean {
  return linearRgb(l, c, h).every((v) => v >= -0.0005 && v <= 1.0005);
}

/** The highest chroma sRGB can show at this lightness and hue. */
export function maxChroma(l: number, h: number): number {
  let lo = 0;
  let hi = 0.4;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (displayable(l, mid, h)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** The pure colour of an HSL hue (`hsl(h 100% 50%)`) as sRGB 0..1. */
function pure(hue: number): [number, number, number] {
  const k = (n: number) => (n + hue / 30) % 12;
  const f = (n: number) => 0.5 - 0.5 * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)];
}

const round = (v: number) => Math.round(v * 10000) / 10000;
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export function accentTone(hslHue: number): AccentTone {
  const p = oklch(...pure(((hslHue % 360) + 360) % 360));
  const h = (p.h + 360) % 360;
  // Just inside the gamut, so rounding never pushes a channel out of range.
  const at = (l: number): Tone => ({ l: round(l), c: round(maxChroma(l, h) * 0.98) });
  return {
    h: Math.round(h * 10) / 10,
    // Light enough to read on near-black, dark enough to carry white text on a light page.
    dark: at(clamp(p.l, 0.64, 0.88)),
    light: at(clamp(p.l, 0.45, 0.54)),
    text: at(clamp(p.l, 0.76, 0.9)),
  };
}
