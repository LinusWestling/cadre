import type { PreviewKind } from '@aieditor/shared';

export function fileIconType(kind: PreviewKind, path: string) {
  switch (kind) {
    case 'office': {
      const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
      if (ext === 'docx') return 'word';
      if (ext === 'pptx') return 'slides';
      if (ext === 'xlsx') return 'sheet';
      return 'file';
    }
    case 'csv':
      return 'sheet';
    case 'text':
    case 'unknown':
      return 'file';
    default:
      return kind;
  }
}
