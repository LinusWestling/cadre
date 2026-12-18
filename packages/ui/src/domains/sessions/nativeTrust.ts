/** Claude Code's workspace-trust dialog, by either title it has used. Any other title stays a generic question. */
export function isTrustDialog(title: string | null | undefined): boolean {
  return /do you trust the files in this folder|is this a project you created or one you trust/i.test(
    title ?? '',
  );
}

/** Keep the CLI's actual choice if it is unfamiliar. These labels still select the same PTY options. */
export function trustOption(label: string): string {
  if (/^yes,?\s+(?:I trust|proceed)/i.test(label)) return 'Trust this folder';
  if (/^no,?\s+exit/i.test(label)) return 'Cancel task';
  return label;
}
