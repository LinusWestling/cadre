const NAMED = 3;

/** What an HTML page could not load, in one line. */
export function missingText(files: string[]): string {
  const rest = files.length - NAMED;
  return `Couldn’t load ${files.slice(0, NAMED).join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`;
}
