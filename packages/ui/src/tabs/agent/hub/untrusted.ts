/** One-line preview of agent-written hub text for a collapsed card: the first non-empty line, trimmed. */
export function hubPreview(text: string, max = 140): string {
  const line =
    text
      .split('\n')
      .find((l) => l.trim() !== '')
      ?.trim() ?? '';
  // By code point, so an emoji at the cut is kept whole or dropped, never split into a lone surrogate.
  const chars = Array.from(line);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : line;
}
