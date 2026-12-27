import type { PreviewItem } from '@aieditor/shared';
export function excerptKey(item: PreviewItem) {
  return item.kind === 'markdown' && item.size <= 256 * 1024
    ? JSON.stringify([item.repoId, item.id, item.path, item.mtimeMs, item.size])
    : undefined;
}
export function outputSessionName(title: string | undefined): string {
  return title?.trim() || 'Unknown chat';
}
