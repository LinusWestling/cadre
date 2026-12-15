import type { ConflictFile } from '@aieditor/shared';
import type { CSSProperties, ReactNode } from 'react';
import { Empty } from '../../design/layout.tsx';
import { highlight } from '../../domains/git/highlight.tsx';

/**
 * An empty state of the resolver. `Empty` is placed absolutely, so it sits in a box of its own (`.fill`):
 * straight inside the panel it spreads over the whole tab, on top of the file list and of "Complete merge".
 */
export function ConflictNote(props: Parameters<typeof Empty>[0]) {
  return (
    <div className="fill">
      <Empty tone="t2" {...props} />
    </div>
  );
}

/**
 * A conflict with no text to edit: one side deleted or renamed the file, or the file is binary. It is settled
 * by keeping one side's file whole (never through text) or by deleting it.
 */
export function FileChoice({
  file,
  busy,
  onKeep,
  onDelete,
}: {
  file: ConflictFile;
  busy: boolean;
  onKeep: (side: 'ours' | 'theirs') => void;
  onDelete: () => void;
}) {
  const twoSides = file.ours !== null && file.theirs !== null;
  const title = twoSides
    ? 'Binary file changed on both sides'
    : file.kind === 'deleted-by-them' || file.kind === 'deleted-by-us'
      ? 'Modified on one side, deleted on the other'
      : file.kind === 'both-deleted'
        ? 'Deleted on both sides'
        : 'Added on one side only';
  const keep = (side: 'ours' | 'theirs', label: string, cls: string) => (
    <button
      type="button"
      className={`btn ${cls}`}
      disabled={busy}
      onClick={() => onKeep(side)}
      data-testid={`keep-file-${side}`}
    >
      {label}
    </button>
  );
  return (
    <ConflictNote
      icon="warn"
      iconTone="warn"
      testId="conflict-nontext"
      title={title}
      action={
        twoSides ? (
          <>
            {keep('ours', 'Keep yours', 'pri')}
            {keep('theirs', 'Keep incoming', '')}
          </>
        ) : (
          <>
            {file.ours !== null && keep('ours', 'Keep the file', 'pri')}
            {file.ours === null && file.theirs !== null && keep('theirs', 'Keep the file', 'pri')}
            <button
              type="button"
              className="btn danger"
              disabled={busy}
              onClick={onDelete}
              data-testid="delete-file"
            >
              Delete the file
            </button>
          </>
        )
      }
    />
  );
}

/** A few lines of one side of a conflict, the conflicting ones marked. */
export function Snippet({
  lines,
  first,
  mark,
}: {
  lines: Array<{ text: string; hit: boolean }>;
  first: number;
  mark: '+' | '';
}) {
  return (
    <div className="code" data-testid="snippet">
      {lines.map((l, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static snippet
        <div key={i} className={`ln ${l.hit ? 'add' : ''}`}>
          <i>{first + i}</i>
          <s>{l.hit ? mark : ''}</s>
          <span>{highlight(l.text)}</span>
        </div>
      ))}
    </div>
  );
}

/** One column of the resolver: a header row (title, actions), then its content. */
export function Col({
  title,
  acts,
  mid,
  place,
  children,
}: {
  title: ReactNode;
  acts?: ReactNode;
  mid?: boolean;
  /** Grid placement overrides (stacked layout on narrow windows). */
  place?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div className={`col cf-col${mid ? ' mid' : ''}`} style={place}>
      <div className="ph">
        {title}
        <span className="sp" />
        {acts}
      </div>
      <div className="fill">{children}</div>
    </div>
  );
}
