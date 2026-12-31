/**
 * The one line-break rule for text people write. Pasted rich text carries U+2028/U+2029 separators: iOS
 * draws each as a line, desktop Chromium draws nothing. Beside a real newline a separator is a leftover
 * of the same break. On its own it is the break.
 */
export function plainText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\n\u2028\u2029]+/g, (run) =>
      run.includes('\n') ? run.replace(/[\u2028\u2029]+/g, '') : '\n'.repeat(run.length),
    );
}

/** A title: every break or run of spaces becomes one space, as it is drawn. */
export function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}
