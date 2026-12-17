export function outputSessionName(title: string | undefined): string {
  return title?.trim() || 'Unknown chat';
}
