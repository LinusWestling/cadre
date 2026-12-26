import type { RecentRepo, RepoInfo } from '@aieditor/shared';
import { latest } from '../api/latest.ts';
import type { LiveApi } from '../api/live.ts';

/** One subscription per open connection. Restore from the same list that labels the switcher. */
export function watchRepositories(
  api: Pick<LiveApi, 'call' | 'on'>,
  publish: (repos: RecentRepo[]) => void,
  lastId: string | null,
  restore?: (repo: RepoInfo | null) => void,
) {
  const requests = latest();
  async function load() {
    const current = requests.begin();
    let selected: RepoInfo | null = null;
    try {
      const known = await api.call('repo.recent', {});
      if (!current()) return;
      publish(known);
      if (!restore) return;
      const visible = known.filter((r) => !r.hidden);
      const pick = visible.find((r) => r.id === lastId) ?? visible[0];
      if (pick) selected = await api.call('repo.get', { repoId: pick.id });
    } catch {
      // Keep the last list. A missing checkout must not block startup.
    }
    if (current() && restore) {
      restore(selected);
      restore = undefined;
    }
  }
  const offUpdate = api.on('repo.updated', load);
  const offForget = api.on('repo.forgotten', load);
  void load();
  return () => {
    requests.cancel();
    offUpdate();
    offForget();
  };
}
