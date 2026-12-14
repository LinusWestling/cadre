import { describe, expect, it } from 'vitest';
import { accentTone, maxChroma } from './accentTone.ts';

describe('accentTone', () => {
  it('maps the slider hue to the OKLCH hue of that colour: red is red, green is green, blue is blue', () => {
    expect(accentTone(0).h).toBeCloseTo(29.2, 0);
    expect(accentTone(120).h).toBeCloseTo(142.5, 0);
    expect(accentTone(240).h).toBeCloseTo(264.1, 0);
    expect(accentTone(360).h).toBeCloseTo(accentTone(0).h, 5);
  });

  it('gives pure red and green on the dark theme at full strength', () => {
    const red = accentTone(0).dark;
    expect(red.l).toBeCloseTo(0.628, 2);
    expect(red.c).toBeGreaterThan(0.24);
    const green = accentTone(120).dark;
    expect(green.l).toBeCloseTo(0.866, 2);
    expect(green.c).toBeGreaterThan(0.27);
  });

  it('keeps every tone readable on its theme and inside what the screen can show', () => {
    for (let hue = 0; hue <= 360; hue += 15) {
      const t = accentTone(hue);
      expect(t.dark.l).toBeGreaterThanOrEqual(0.62);
      expect(t.dark.l).toBeLessThanOrEqual(0.88);
      expect(t.light.l).toBeGreaterThanOrEqual(0.45);
      expect(t.light.l).toBeLessThanOrEqual(0.58);
      for (const tone of [t.dark, t.light, t.text]) {
        expect(tone.c).toBeGreaterThan(0.08);
        expect(tone.c).toBeLessThanOrEqual(maxChroma(tone.l, t.h));
      }
    }
  });
});
