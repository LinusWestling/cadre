// Keep direction controls and hidden instructions visible in plain text and tool output.
export function visibleIssueText(value: string) {
  return value
    .replace(/[\r\n\t\u2028\u2029]+/gu, ' ')
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Default_Ignorable_Code_Point}]/gu, (c) =>
      c === '\ufe0e' || c === '\ufe0f'
        ? c
        : '[U+' + c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0') + ']',
    );
}
