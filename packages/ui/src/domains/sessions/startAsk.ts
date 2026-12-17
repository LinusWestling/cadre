import { PROVIDERS } from '@aieditor/shared';
import { useAction } from '../../api/action.ts';
import { useApp } from '../../state/app.tsx';
import { selectSession } from '../../state/reviewLink.ts';
import { type AskTarget, askTarget, askTitle } from './askAi.ts';
import { useNewSessionDefaults } from './newSession.ts';

/**
 * Start a new session from another screen, in the checkout that screen shows, with what an untouched draft
 * would use (agent, model, mode). `blocked` says why that is not possible right now. `start` takes the title's
 * text and the first message, built for where the session works; it resolves to the session's id.
 */
export function useStartAsk() {
  const { api, repo, repos, setTab } = useApp();
  const pick = useNewSessionDefaults();
  const agent = PROVIDERS[pick.provider].label;
  const blocked = !repo
    ? 'Open a repository first'
    : pick.status.ok && pick.info
      ? null
      : pick.loading
        ? 'Checking the agents…'
        : pick.status.signedOut
          ? `Sign in to ${agent} on the Agent tab first`
          : 'Connect an agent on the Agent tab first';
  const [start, busy] = useAction(async (title: string, prompt: (t: AskTarget) => string) => {
    if (blocked || !repo || !pick.info) throw new Error(blocked ?? 'Open a repository first');
    const target = askTarget(repo, repos);
    const s = await api.call('session.create', {
      repoId: target.repoId,
      provider: pick.provider,
      backend: pick.info.backend,
      mode: pick.mode,
      worktree: target.worktree,
      title: askTitle(title),
      ...(pick.model ? { model: pick.model } : {}),
      ...(pick.effort ? { effort: pick.effort } : {}),
      prompt: prompt(target),
    });
    return s.id;
  });
  const openChat = (id: string) => {
    setTab('agent');
    selectSession(id);
  };
  return { agent, blocked, busy, start, openChat };
}
