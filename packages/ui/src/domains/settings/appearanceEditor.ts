import type { AppearancePatch } from '../../state/appearance.ts';

export interface Draft {
  patch: AppearancePatch;
  pending?: AppearancePatch;
  result?: 'failed' | 'saved';
}

export const cleanDraft: Draft = { patch: {} };

type Action = { edit: AppearancePatch } | 'submit' | 'saved' | 'failed' | 'revert';

function combine(first: AppearancePatch, last: AppearancePatch): AppearancePatch {
  return { ...first, ...last, levels: { ...first.levels, ...last.levels } };
}

// While Apply is pending, keep subsequent edits separate. A success retires only
// the submitted changes, and a failure brings them back underneath newer edits.
export function draftChanges(draft: Draft): AppearancePatch {
  return draft.pending ? combine(draft.pending, draft.patch) : draft.patch;
}

export function editDraft(draft: Draft, action: Action): Draft {
  switch (action) {
    case 'revert':
      return cleanDraft;
    case 'submit':
      return { pending: draft.patch, patch: {} };
    case 'saved':
      return { patch: draft.patch, result: 'saved' };
    case 'failed':
      return { patch: draftChanges(draft), result: 'failed' };
    default:
      return { pending: draft.pending, patch: combine(draft.patch, action.edit) };
  }
}

export async function saveDraft(
  patch: AppearancePatch,
  commit: (patch: AppearancePatch) => Promise<void>,
  dispatch: (action: Action) => void,
) {
  dispatch('submit');
  try {
    await commit(patch);
  } catch {
    dispatch('failed');
    throw new Error('Could not save appearance. Please try again.');
  }
  dispatch('saved');
}
