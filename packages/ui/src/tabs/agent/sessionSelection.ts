import type { SessionSummary } from '@aieditor/shared';

type Chat = Pick<SessionSummary, 'id' | 'repoId' | 'archived' | 'updatedAt' | 'parentId'>;
export type Selection = Pick<Chat, 'id' | 'archived'>;

export function sessionSelection(
  all: readonly Chat[],
  repoId: string,
  picked: Selection | null,
  last: string,
): Selection | 'draft' | null {
  const own = all.find((s) => s.id === picked?.id && s.repoId === repoId);
  // An explicit choice can open history. An update to the current chat must never reveal the archive.
  if (own) return own.archived && !picked?.archived ? 'draft' : own;
  const mine = all.filter((s) => s.repoId === repoId && !s.archived);
  return (
    mine.find((s) => s.id === last) ??
    mine.filter((s) => !s.parentId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ??
    null
  );
}
