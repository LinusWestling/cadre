import { z } from 'zod';

export const githubRepo = z
  .string()
  .max(200)
  .regex(/^[\w-]+\/[\w.-]+$/)
  .refine((name) => !['.', '..'].includes(name.split('/')[1] ?? ''));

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

// A single long title or expanded control sequence must not stall an entire read.
export function clippedIssueText(raw: string, limit: number) {
  const text = visibleIssueText(raw).trim();
  if (text.length <= limit) return text;
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}
