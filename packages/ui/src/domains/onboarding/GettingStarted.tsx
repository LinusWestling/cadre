import { IconButton } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { useApp } from '../../state/app.tsx';
import { desktop } from '../../state/desktop.ts';
import { overlays } from '../../state/overlays.ts';
import { useChecklist } from './data.ts';
import type { StepId } from './logic.ts';
import './onboarding.css';

/**
 * Getting started (D42): the steps from an empty app to a reviewed first change, each ticked off by what the user
 * actually did. Shown on the new-session screen until every step is done or it is dismissed.
 * `onTask`: focus the composer (the screen owns it).
 */
export function GettingStarted({ onTask }: { onTask: () => void }) {
  const { api, setRepo, setTab, toast } = useApp();
  const c = useChecklist();
  if (!c.visible) return null;
  const go: Record<StepId, () => void> = {
    repo: async () => {
      const path = await desktop?.pickFolder();
      if (!path) return;
      try {
        setRepo(await api.call('repo.open', { path }));
      } catch (e) {
        toast((e as Error).message, 'error');
      }
    },
    agent: () => overlays.openSettings('agents'),
    task: onTask,
    review: () => setTab('review'),
    preview: () => setTab('preview'),
    phone: () => overlays.openSettings('remote'),
  };
  return (
    <section className="gs" aria-label="Getting started" data-testid="getting-started">
      <div className="gs-hd">
        <b>Getting started</b>
        <span className="t3 sm" data-testid="gs-progress">
          <RollingNumber value={c.done} /> of {c.required}
        </span>
        <span className="grow" />
        <IconButton
          icon="x"
          label="Hide getting started"
          size="s"
          ghost
          onClick={c.dismiss}
          data-testid="gs-dismiss"
        />
      </div>
      <ol className="gs-list">
        {c.steps.map((s) => (
          <li
            key={s.id}
            aria-label={s.done ? `${s.title}, done` : undefined}
            className={`gs-step${s.done ? ' done' : ''}${c.next === s.id ? ' next' : ''}`}
            data-testid={`gs-${s.id}`}
          >
            <span className="gs-mark" aria-hidden="true">
              {s.done ? <Icon name="check" size="s" /> : null}
            </span>
            <span className="gs-txt">
              <span className="gs-t">
                {s.title}
                {s.optional && <span className="t3 xs"> · optional</span>}
              </span>
              {c.next === s.id && <span className="t2">{s.hint}</span>}
            </span>
            {!s.done && (
              <button type="button" className="btn sm" onClick={go[s.id]}>
                {s.action}
              </button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
