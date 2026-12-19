import type { RecentRepo } from '@aieditor/shared';
import type { ApiClient } from '../../api/client.ts';

/** Resolve against the originating session, then look up the exact file inside its open workspace. */
export async function sessionFilePreview(
  api: Pick<ApiClient, 'call'>,
  sessionId: string,
  path: string,
  repos: ReadonlyArray<Pick<RecentRepo, 'id' | 'path'>>,
) {
  const { desktopPath } = await api.call('session.fileUrl', { sessionId, path });
  if (!desktopPath) throw new Error('File is unavailable in Preview.');
  const normalize = (p: string) => (/^[a-z]:[\\/]/i.test(p) ? p.replaceAll('\\', '/') : p);
  const absolute = normalize(desktopPath);
  const roots = repos.map((repo) => ({ id: repo.id, prefix: normalize(repo.path).replace(/\/?$/, '/') }));
  const root = roots
    .sort((a, b) => b.prefix.length - a.prefix.length)
    .find((r) => absolute.startsWith(r.prefix));
  if (!root) throw new Error('Preview can only show files in an open workspace.');
  const relative = absolute.slice(root.prefix.length);
  const items = await api.call('preview.list', { repoId: root.id, target: relative });
  const item = items.find((entry) => entry.path === relative);
  if (!item) throw new Error(`File is not listed in Preview: ${relative}`);
  return item;
}
