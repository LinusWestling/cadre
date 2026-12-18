/** One-line preview of agent-written hub text for a collapsed card: the first non-empty line, trimmed. */
export function hubPreview(text: string, max = 140): string {
  const line =
    text
      .split('\n')
      .find((l) => l.trim() !== '')
      ?.trim() ?? '';
  return line.length > max ? `${line.slice(0, max)}…` : line;
}
