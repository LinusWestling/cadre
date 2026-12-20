import type { RecentRepo } from '@aieditor/shared';
import type { ApiClient } from '../../api/client.ts';
import type { PreviewSelection } from '../../state/previewLink.ts';

/** Resolve against the originating session, then look up the exact file inside its open workspace. */
export async function sessionFilePreview(
  api: Pick<ApiClient, 'call'>,
  sessionId: string,
  path: string,
  repos: ReadonlyArray<Pick<RecentRepo, 'id' | 'path'>>,
): Promise<PreviewSelection> {
  const { desktopPath, desktopPreview, url } = await api.call('session.fileUrl', { sessionId, path });
  if (!desktopPath) throw new Error('File is unavailable in Preview.');
  const normalize = (p: string) => (/^[a-z]:[\\/]/i.test(p) ? p.replaceAll('\\', '/') : p);
  const absolute = normalize(desktopPath);
  const roots = repos.map((repo) => ({ id: repo.id, prefix: normalize(repo.path).replace(/\/?$/, '/') }));
  const root = roots
    .sort((a, b) => b.prefix.length - a.prefix.length)
    .find((r) => absolute.startsWith(r.prefix));
  if (root) {
    const relative = absolute.slice(root.prefix.length);
    const items = await api.call('preview.list', { repoId: root.id, target: relative });
    const item = items.find((entry) => entry.path === relative);
    if (item) return item;
  }
  // An authorized agent link may live outside every open repo, or under a nested Git checkout.
  // Use its exact file grant in the active tab without granting access to the surrounding folder.
  const active = repos[0];
  if (!active || !desktopPreview || !url) throw new Error(`File is not listed in Preview: ${path}`);
  return {
    ...desktopPreview,
    id: `chat:${sessionId}:${absolute}`,
    repoId: active.id,
    path: absolute,
    origin: 'file',
    chatUrl: url,
  };
}
