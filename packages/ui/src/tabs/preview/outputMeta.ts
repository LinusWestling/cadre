import type { PreviewItem } from '@aieditor/shared';
export const MAX_EXCERPT_FILE_BYTES = 256 * 1024;
export function excerptKey(item: PreviewItem) {
  return ['markdown', 'html', 'csv', 'text'].includes(item.kind) && item.size <= MAX_EXCERPT_FILE_BYTES
    ? JSON.stringify([item.repoId, item.id, item.path, item.kind, item.mtimeMs, item.fileMtimeMs, item.size])
    : undefined;
}
/** Selection follows the same revision through sorting, never a different file at that index. */
export function selectedExcerpt(items: PreviewItem[], key: string | undefined) {
  return key ? items.find((item) => excerptKey(item) === key) : undefined;
}
export function outputSessionName(title: string | undefined): string {
  return title?.trim() || 'Unknown chat';
}

/** The signed file route returns the current total in Content-Range. Ask for just enough
 * UTF-8 bytes for 480 code points and reject an oversized file before reading any text. */
const PREFIX_BYTES = 2048;
export async function fetchExcerpt(url: string, signal: AbortSignal) {
  const response = await fetch(url, { headers: { Range: `bytes=0-${PREFIX_BYTES - 1}` }, signal });
  const range = /^bytes 0-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '');
  const length = response.headers.get('content-length');
  const size =
    response.status === 206 && range
      ? Number(range[2])
      : response.status === 200 && length !== null
        ? Number(length)
        : NaN;
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_EXCERPT_FILE_BYTES) {
    await response.body?.cancel();
    throw new Error('Excerpt unavailable');
  }
  if (size === 0) {
    await response.body?.cancel();
    return '';
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing excerpt');
  const bytes = new Uint8Array(Math.min(size, PREFIX_BYTES));
  let offset = 0;
  try {
    while (offset < bytes.length) {
      const { done, value } = await reader.read();
      if (done) throw new Error('Incomplete excerpt');
      const chunk = value.subarray(0, bytes.length - offset);
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
  } finally {
    await reader.cancel();
  }
  const chars = Array.from(new TextDecoder().decode(bytes));
  return chars.slice(0, 480).join('') + (chars.length > 480 || size > bytes.length ? '…' : '');
}
