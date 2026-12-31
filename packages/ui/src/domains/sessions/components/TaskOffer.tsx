import { type SessionSummary, TASK_LIMITS } from '@aieditor/shared';
import { useEffect, useRef } from 'react';
import { IconButton } from '../../../design/controls.tsx';
import { Icon } from '../../../design/Icon.tsx';
import { showTask } from '../../../state/reviewLink.ts';
import { useTaskOffer } from '../data.ts';
import { offerCards } from '../taskOffers.ts';
import './task.css';

/** An agent suggests a task. Nothing is saved until the user adds it. */
export function TaskOffer({ session }: { session: SessionSummary }) {
  const offer = useTaskOffer(session);
  const open = useRef<HTMLButtonElement>(null);
  const added = offer?.card.added;
  const acted = useRef(false);
  useEffect(() => {
    if (added && acted.current) open.current?.focus({ preventScroll: true });
    acted.current = false;
  }, [added]);
  // The line about an added task has done its job once the user leaves the chat.
  useEffect(
    () => () => {
      if (offerCards.get(session.id)?.added) offerCards.set(session.id, undefined);
    },
    [session.id],
  );
  if (!offer) return null;
  const { card, repoId, set } = offer;
  if (added)
    return (
      <div className="task-added row sm t2" role="status" data-testid="task-added">
        <Icon name="check" size="s" />
        Added to Tasks
        <button
          type="button"
          ref={open}
          className="btn sm ghost"
          onClick={() => showTask({ repoId, taskId: added })}
        >
          Open
        </button>
      </div>
    );
  return (
    <section className="task-offer" aria-label="Suggested task" data-testid="task-offer">
      <input
        className="task-offer-title"
        value={card.title}
        maxLength={TASK_LIMITS.title}
        aria-label="Task name"
        disabled={card.saving}
        onChange={(e) => set({ title: e.target.value })}
      />
      {card.items.map((text) => (
        <div key={text} className="task-offer-item">
          <span className="chk" aria-hidden="true" />
          <span className="grow pre-wrap">{text}</span>
          <IconButton
            ghost
            size="s"
            icon="x"
            label={`Remove ${text}`}
            title="Remove"
            disabled={card.saving}
            onClick={() => set({ items: card.items.filter((item) => item !== text) })}
          />
        </div>
      ))}
      <div className="row wrap task-offer-actions">
        <button
          type="button"
          className="btn sm pri"
          disabled={card.saving || !card.title.trim()}
          onClick={() => {
            acted.current = true;
            void offer.add();
          }}
        >
          {card.saving ? 'Adding…' : card.failed ? 'Retry' : 'Add to Tasks'}
        </button>
        <button
          type="button"
          className="btn sm ghost"
          disabled={card.saving}
          onClick={() => void offer.dismiss()}
        >
          Not now
        </button>
        {card.failed && (
          <span className="sm bad-t" role="alert">
            Couldn’t save
          </span>
        )}
      </div>
    </section>
  );
}
