import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { RollingNumber, rollDigit, rollParts } from './RollingNumber.tsx';

/** The text a person (or a screen reader) gets: the markup without any tags. */
const textOf = (html: string): string =>
  Array.from(html.matchAll(/>([^<]+)</g), (match) => match[1]).join('');

const VALUES = ['99', '100', '9 files', '1/4', '+1.2M', '\u221221', '$1.20', 'unknown', '', 0, 1234.5];

describe('rollParts', () => {
  it('counts the digits from the right, so a growing number keeps its place', () => {
    const before = rollParts(99).map((p) => p.key);
    const after = rollParts(100).map((p) => p.key);
    expect(before).toEqual(['d1', 'd0']);
    expect(after).toEqual(['d2', 'd1', 'd0']);
    // 99 -> 100 keeps the ones and the tens, and only adds a new digit on the left.
    expect(after.filter((k) => before.includes(k))).toEqual(['d1', 'd0']);
    expect(after.filter((k) => !before.includes(k))).toEqual(['d2']);
  });

  it('keeps the text and the ones in place when the number grows', () => {
    // "9 files" -> "10 files": the words do not move, only a digit is added on the left.
    const before = rollParts('9 files').map((p) => p.key);
    const after = rollParts('10 files').map((p) => p.key);
    expect(before).toEqual(['d0', 't0']);
    expect(after).toEqual(['d1', 'd0', 't0']);
    expect(after.filter((k) => before.includes(k))).toEqual(['d0', 't0']);
    expect(after.filter((k) => !before.includes(k))).toEqual(['d1']);
    // "1/4" -> "2/4": the same two digits, the value of the first one changes.
    expect(rollParts('1/4').map((p) => p.key)).toEqual(rollParts('2/4').map((p) => p.key));
    expect(rollParts('2/4').map((p) => ('digit' in p ? p.digit : p.text))).toEqual([2, '/', 4]);
  });

  it.each([
    ['9 files', ['d0', 't0']],
    ['1/4', ['d1', 't1', 'd0']],
    ['+1.2M', ['t2', 'd1', 't1', 'd0', 't0']],
    ['\u221221', ['t2', 'd1', 'd0']],
    ['$1.20', ['t3', 'd2', 't2', 'd1', 'd0']],
    ['unknown', ['t0']],
    ['', []],
    [0, ['d0']],
  ])('splits %j into digits and text', (value, keys) => {
    expect(rollParts(value).map((p) => p.key)).toEqual(keys);
  });

  it('gives every part its own key', () => {
    for (const value of VALUES) {
      const keys = rollParts(value).map((p) => p.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it('joins back to the value it was given', () => {
    for (const value of VALUES) {
      const joined = rollParts(value)
        .map((p) => ('digit' in p ? String(p.digit) : p.text))
        .join('');
      expect(joined).toBe(String(value));
    }
  });
});

describe('RollingNumber', () => {
  it('shows the plain value once, and hides the digits from screen readers', () => {
    const html = renderToStaticMarkup(createElement(RollingNumber, { value: '9 files' }));
    expect(textOf(html)).toBe('9 files');
    // The plain value is the only text in the markup: the digits live in generated content.
    expect(html).toContain('<span class="vh">9 files</span>');
    expect(html).toContain('<span class="rn-v" aria-hidden="true">');
    expect(textOf(html).match(/9 files/g)).toHaveLength(1);
  });

  it('shows a plain number as its text too', () => {
    const html = renderToStaticMarkup(createElement(RollingNumber, { value: 0 }));
    expect(textOf(html)).toBe('0');
    expect(html).toContain('<span class="vh">0</span>');
  });

  it('lays out each final glyph directly, with no resting offset or previous digit', () => {
    const html = renderToStaticMarkup(createElement(RollingNumber, { value: 12 }));
    expect(html).toContain('class="rn-face" data-digit="1"');
    expect(html).toContain('class="rn-face" data-digit="2"');
    expect(html).not.toMatch(/data-from|style=/);
    // One column per digit, and no digit is written as text.
    expect(html.match(/class="rn-d"/g)).toHaveLength(2);
    expect(textOf(html)).toBe('12');
  });

  it('adds the class name it is given', () => {
    expect(renderToStaticMarkup(createElement(RollingNumber, { value: 1, className: 'big' }))).toContain(
      'class="rn big"',
    );
    expect(renderToStaticMarkup(createElement(RollingNumber, { value: 1 }))).toMatch(/class="rn"/);
  });
});

it('cancels the previous roll and leaves no transform or outgoing glyph after rapid changes', () => {
  const effects: { cancel: ReturnType<typeof vi.fn>; onfinish: (() => void) | null }[] = [];
  const animate = vi.fn(() => {
    const effect = { cancel: vi.fn(), onfinish: null };
    effects.push(effect);
    return effect;
  });
  const face = { dataset: {}, animate } as unknown as HTMLSpanElement;
  const motion = { matches: false };
  vi.stubGlobal('window', { matchMedia: () => motion });
  try {
    rollDigit(face, 9, 9);
    expect(animate).not.toHaveBeenCalled();
    const interrupt = rollDigit(face, 9, 1);
    expect(face.dataset.from).toBe('9');
    interrupt?.();
    expect(effects[0]?.cancel).toHaveBeenCalledOnce();
    expect(effects[0]?.onfinish).toBeNull();
    expect(face.dataset.from).toBeUndefined();
    rollDigit(face, 1, 7);
    expect(face.dataset.from).toBe('1');
    expect(animate).toHaveBeenLastCalledWith(
      [{ transform: 'translateY(100%)' }, { transform: 'none' }],
      expect.not.objectContaining({ fill: expect.anything() }),
    );
    effects[1]?.onfinish?.();
    expect(face.dataset.from).toBeUndefined();
    motion.matches = true;
    rollDigit(face, 7, 3);
    expect(animate).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
