import type { TabId } from './app.tsx';

export interface RepoPill {
  text: string;
  /** Shown but not a switcher: the Agent tab spans every repository, a new session picks its own. */
  locked: boolean;
  title: string | undefined;
}

/**
 * The top bar's repository pill. On the Agent tab it is locked (a session's repository is chosen by opening that
 * session, a new one picks it in the composer) and names the repository or folder the open session works in, or
 * says that none is selected. On Code review and Preview it is the switcher. Blank while that is `restoring`.
 */
export function repoPill(
  tab: TabId,
  repo: { label: string; path: string } | null,
  restoring: boolean,
): RepoPill {
  if (tab === 'agent') {
    return {
      text: repo?.label ?? (restoring ? ' ' : 'Not selected'),
      locked: true,
      title: repo ? `${repo.path} · open a session of another repository to switch` : undefined,
    };
  }
  return {
    text: repo?.label ?? (restoring ? ' ' : 'Open a repository'),
    locked: false,
    title: repo?.path,
  };
}
