/** Keep the CLI's actual choice if it is unfamiliar. These labels still select the same PTY options. */
export function trustOption(label: string): string {
  if (/^yes,?\s+(?:I trust|proceed)/i.test(label)) return 'Trust this folder';
  if (/^no,?\s+exit/i.test(label)) return 'Cancel task';
  return label;
}
