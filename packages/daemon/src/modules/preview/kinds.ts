import path from 'node:path';
import type { PreviewKind } from '@aieditor/shared';

const KINDS: Record<string, PreviewKind> = {
  '.pdf': 'pdf',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.webp': 'image',
  '.avif': 'image',
  '.bmp': 'image',
  '.ico': 'image',
  '.svg': 'svg',
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.csv': 'csv',
  '.tsv': 'csv',
  '.docx': 'office',
  '.pptx': 'office',
  '.xlsx': 'office',
  '.mp4': 'video',
  '.webm': 'video',
  '.mov': 'video',
  '.m4v': 'video',
  '.mp3': 'audio',
  '.wav': 'audio',
  '.ogg': 'audio',
  '.m4a': 'audio',
  '.flac': 'audio',
  '.html': 'html',
  '.htm': 'html',
  '.txt': 'text',
  '.log': 'text',
  '.json': 'text',
};

export const kindOf = (file: string): PreviewKind => KINDS[path.extname(file).toLowerCase()] ?? 'unknown';

/** Direct links also open source files. The text viewer checks for binary data before rendering. */
export function linkedKind(file: string): PreviewKind {
  const kind = kindOf(file);
  return kind === 'unknown' ? 'text' : kind;
}

/** Kinds worth listing in the file tree and the outputs feed (plain text/code belongs to the editor). */
export const isPreviewable = (kind: PreviewKind): boolean => kind !== 'text' && kind !== 'unknown';

/** Kinds that may be shown inline by the browser; everything else is a download. */
export const inlineKinds: ReadonlySet<PreviewKind> = new Set([
  'pdf',
  'image',
  'video',
  'audio',
  'csv',
  'markdown',
  'text',
]);
