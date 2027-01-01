import { type ReactNode, useId } from 'react';
import { IconButton } from '../../../design/controls.tsx';
import { Icon } from '../../../design/Icon.tsx';
import { useFoldMotion } from '../../../design/motion.ts';

export function RepositoryGroup({
  name,
  folder,
  folded,
  current,
  needs,
  running,
  summary,
  onToggle,
  onNew,
  onReview,
  draft,
  tasks,
  children,
}: {
  name: string;
  folder: boolean;
  folded: boolean;
  current: boolean;
  needs: boolean;
  running: boolean;
  summary: string;
  onToggle: () => void;
  onNew: () => void;
  onReview: (() => void) | undefined;
  draft: ReactNode;
  tasks?: ReactNode;
  children?: ReactNode;
}) {
  const motion = useFoldMotion(folded);
  const contentId = useId();
  const summaryId = useId();
  const tally = (
    <>
      {needs ? <Icon name="shield" size="s" /> : running && <Icon name="play" size="s" />}
      <span data-testid="repo-group-count">{summary}</span>
    </>
  );
  return (
    <div
      ref={motion.node}
      className={`sx-rg${current ? ' current' : ''}${folded && !draft ? ' folded' : ''}`}
      data-testid="repo-group"
    >
      <div className="sx-rgr">
        <button
          type="button"
          className="sx-rgh"
          aria-expanded={!folded}
          aria-controls={contentId}
          aria-describedby={summaryId}
          aria-label={folded && current ? `${name}, contains selected session` : undefined}
          title={name}
          data-testid="repo-group-toggle"
          onClick={(e) => {
            motion.prepare(e);
            onToggle();
          }}
        >
          <Icon name="cr" size="s" />
          <span className="sx-rg-icon">
            <Icon name={folder || folded ? 'folder' : 'branch'} />
          </span>
          <span className="n">{name}</span>
        </button>
        {onReview ? (
          <button
            type="button"
            id={summaryId}
            className="sx-rg-count need"
            aria-label={`${summary} in ${name}, review next approval`}
            onClick={onReview}
          >
            {tally}
          </button>
        ) : (
          <span id={summaryId} className={`sx-rg-count${needs ? ' need' : running ? ' run' : ''}`}>
            {tally}
          </span>
        )}
        {tasks}
        <IconButton
          icon="plus"
          label={`New session in ${name}`}
          size="s"
          ghost
          className="sx-rg-new"
          data-testid="repo-group-new"
          onClick={onNew}
        />
      </div>
      {draft && <div className="sx-rg-draft">{draft}</div>}
      {/* biome-ignore lint/a11y/useSemanticElements: tree group, not a form fieldset */}
      <div id={contentId} className="sx-rg-stack" role="group" hidden={folded}>
        {!folded && children}
      </div>
    </div>
  );
}
