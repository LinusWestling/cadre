import { RollingNumber } from '../../../design/RollingNumber.tsx';
/**
 * The Archived heading's actions: "Select" to tick items and delete them, or "Delete all". While
 * selecting: All/None, "Delete (N)" and Cancel. Deleting is confirmed by the caller.
 */
export function ArchiveActions({
  picked,
  shownIds,
  onPick,
  onDelete,
}: {
  /** Ticked archived items; null when not selecting. */
  picked: ReadonlySet<string> | null;
  /** Every archived item in the list (what "All" and "Delete all" take). */
  shownIds: string[];
  onPick: (next: ReadonlySet<string> | null) => void;
  onDelete: (ids: string[]) => void;
}) {
  if (picked === null)
    return (
      <span className="sx-archived-a">
        <button
          type="button"
          className="btn sm"
          onClick={() => onPick(new Set())}
          data-testid="archived-select"
        >
          Select
        </button>
        <button
          type="button"
          className="btn sm danger"
          onClick={() => onDelete(shownIds)}
          data-testid="archived-delete-all"
        >
          Delete all
        </button>
      </span>
    );
  // Ticks of items that are gone (deleted meanwhile) do not count.
  const ids = shownIds.filter((id) => picked.has(id));
  const all = ids.length === shownIds.length;
  return (
    <span className="sx-archived-a">
      <button
        type="button"
        className="btn sm"
        onClick={() => onPick(all ? new Set() : new Set(shownIds))}
        data-testid="archived-pick-all"
      >
        {all ? 'None' : 'All'}
      </button>
      <button
        type="button"
        className="btn sm danger"
        disabled={ids.length === 0}
        onClick={() => onDelete(ids)}
        data-testid="archived-delete-picked"
      >
        <span>
          Delete (<RollingNumber value={ids.length} />)
        </span>
      </button>
      <button
        type="button"
        className="btn sm"
        onClick={() => onPick(null)}
        data-testid="archived-select-cancel"
      >
        Cancel
      </button>
    </span>
  );
}
