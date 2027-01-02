import { ApiError } from '../../api/client.ts';
import type { LiveApi } from '../../api/live.ts';

export async function addIgnoreLine(api: Pick<LiveApi, 'call'>, repoId: string, pattern: string) {
  const target = { repoId, path: '.gitignore' };
  const file = await api.call('fs.read', target).catch((error: unknown) => {
    if (error instanceof ApiError && error.code === 'not_found') return null;
    throw error;
  });
  if (file?.binary || (file && file.encoding !== 'utf8'))
    throw new Error('Cannot safely edit this .gitignore as text.');
  const content = withIgnoreLine(file?.content ?? '', pattern);
  if (content === null) return false;
  await api.call('fs.write', {
    ...target,
    content,
    ...(file ? { expectedMtimeMs: file.mtimeMs } : { expectedVersion: null }),
  });
  return true;
}

/** Append `pattern` to a .gitignore body (once, on its own line). Returns null when it is already there. */
export function withIgnoreLine(content: string, pattern: string): string | null {
  const bare = pattern.replace(/\/$/, '');
  const has = content
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^\//, '').replace(/\/$/, ''))
    .includes(bare);
  if (has) return null;
  const sep = content === '' || content.endsWith('\n') ? '' : '\n';
  return `${content}${sep}${pattern}\n`;
}
