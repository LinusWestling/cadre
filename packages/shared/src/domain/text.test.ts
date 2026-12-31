import { describe, expect, it } from 'vitest';
import { plainText } from './text.ts';

describe('plainText', () => {
  it.each([
    ['a separator before a newline', 'Kinslope:\u2028\nBillback:', 'Kinslope:\nBillback:'],
    ['a separator after a newline', 'Billback: done\n\u2028Taskie: Done', 'Billback: done\nTaskie: Done'],
    ['separators around a blank line', 'Done\u2028\u2028\n\n2. \u2028return', 'Done\n\n2. \nreturn'],
    ['separators without a newline', 'Phases:\u2028\u2028-', 'Phases:\n\n-'],
    ['paragraph separators', 'a\u2029b', 'a\nb'],
    ['Windows and old Mac newlines', 'a\r\nb\rc', 'a\nb\nc'],
  ])('keeps the intended lines for %s', (_name, raw, text) => {
    expect(plainText(raw)).toBe(text);
    expect(plainText(text)).toBe(text);
  });
  it('leaves intended blank lines, spaces and punctuation alone', () => {
    const text = '  a\n\n\nb  \n\tc ”normal”\n';
    expect(plainText(text)).toBe(text);
  });
});
