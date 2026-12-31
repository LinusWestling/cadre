import type { Automation } from '@aieditor/shared';
import { useRef } from 'react';
import type { Editing } from './AutomationPage.tsx';
import { draftNextTime } from './model.ts';
import { Opening } from './Opening.tsx';
import { PromptBox } from './PromptBox.tsx';
import { NotSaved } from './parts.tsx';
import { SceneLayer } from './Scene.tsx';
import { useHorizon } from './useHorizon.ts';
import { When } from './When.tsx';

/** Before there is any automation: one question, and the days until the answer runs behind it. */
export function FirstAutomation({
  draft,
  onChange,
  agents,
  repos,
  tools,
  now,
  busy,
  error,
  created,
  onCreate,
  onDone,
}: Editing & {
  /** Saved: the opening plays. */
  created: Automation | undefined;
  onCreate: () => void;
  onDone: (job: Automation, title: DOMRect | undefined, run: boolean) => void;
}) {
  const scene = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLFormElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const horizon = useHorizon(scene, layer, {
    next: draftNextTime(draft.schedule, now),
    base: 0.36,
    rise: 40,
  });
  return (
    <div className="auto-scene auto-first" ref={scene}>
      <form
        ref={editor}
        inert={!!created}
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) onCreate();
        }}
      >
        <h1>What should happen while you’re away?</h1>
        <div className="auto-first-form">
          <div ref={box}>
            <PromptBox
              draft={draft}
              agents={agents}
              repos={repos}
              tools={tools}
              onChange={onChange}
              name={
                <input
                  className="auto-boxname"
                  aria-label="Name"
                  placeholder="Name"
                  maxLength={100}
                  value={draft.name}
                  onChange={(e) => {
                    const name = e.currentTarget.value;
                    onChange((d) => ({ ...d, name }));
                  }}
                />
              }
            />
          </div>
          <div className="auto-when">
            <When schedule={draft.schedule} onChange={(schedule) => onChange((d) => ({ ...d, schedule }))} />
            <button type="submit" className="btn pri auto-create" aria-busy={busy} disabled={busy}>
              {busy ? 'Creating…' : 'Create'}
            </button>
          </div>
          {error && !busy && (
            <NotSaved reason={error} onRetry={onCreate}>
              Not created. Your text is still here.
            </NotSaved>
          )}
        </div>
      </form>
      <SceneLayer ref={layer}>
        {created && horizon && (
          <Opening
            horizon={horizon}
            job={created}
            repo={repos.find((r) => r.id === created.repoId)?.label ?? ''}
            connectors={tools.connectors}
            editor={editor}
            box={box}
            onDone={(title, run) => onDone(created, title, run)}
          />
        )}
      </SceneLayer>
    </div>
  );
}
