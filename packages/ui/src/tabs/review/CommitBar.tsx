import { Icon } from '../../design/Icon.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { TextArea } from '../../domains/TextArea.tsx';
import { hint } from '../../state/desktop.ts';

export type CommitProgress = { push: boolean; phase: 'commit' | 'push' };

/** Commit box under the file list (cr-diff). ⌘⏎ commits. "Commit & push" pushes right after. */
export function CommitBar({
  message: msg,
  onMessage,
  stagedCount,
  busy,
  progress,
  onCommit,
}: {
  message: string;
  onMessage: (value: string) => void;
  stagedCount: number;
  busy: boolean;
  progress?: CommitProgress | null;
  onCommit: (message: string, push: boolean) => Promise<boolean>;
}) {
  const can = stagedCount > 0 && msg.trim().length > 0 && !busy && !progress;
  const progressLabel = progress?.phase === 'push' ? 'Pushing…' : progress ? 'Committing…' : undefined;
  const commitHelp =
    progressLabel ??
    (busy
      ? 'Waiting for the current Git operation'
      : stagedCount === 0
        ? 'Stage at least one change first'
        : 'Write a commit message first');
  const go = async (push: boolean) => {
    if (!can) return;
    await onCommit(msg.trim(), push);
  };
  return (
    <div className="commit-bar">
      <label className="in ta">
        <TextArea
          data-testid="commit-message"
          value={msg}
          placeholder={stagedCount ? `Commit message (${hint('⏎')})` : 'Stage changes to commit'}
          aria-label="Commit message"
          onChange={(e) => onMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void go(false);
            }
          }}
          rows={2}
        />
      </label>
      <span className="review-commit-status" role="status">
        {progressLabel}
      </span>
      <div className="row review-commit-actions">
        <span className="sp" />
        <button
          type="button"
          data-testid="commit-push-btn"
          className={`btn sm${can ? '' : ' dis'}`}
          disabled={!can}
          aria-busy={progress?.push === true}
          title={can ? 'Commit, then push' : commitHelp}
          onClick={() => go(true)}
        >
          {progress?.push ? progressLabel : 'Commit & push'}
        </button>
        <button
          type="button"
          data-testid="commit-btn"
          className={`btn sm pri${can ? '' : ' dis'}`}
          disabled={!can}
          aria-busy={progress?.push === false}
          title={can ? `Commit (${hint('⏎')})` : commitHelp}
          onClick={() => go(false)}
        >
          <Icon name="commit" size="s" />
          {progress?.push === false ? (
            progressLabel
          ) : stagedCount > 0 ? (
            <span>
              Commit <RollingNumber value={stagedCount} />
            </span>
          ) : (
            'Commit'
          )}
        </button>
      </div>
    </div>
  );
}
