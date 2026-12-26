import type { SessionSummary } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { archivedText, archiveSet, eachUntilError } from './archiving.ts';

const session = (id: string, parentId?: string, archived?: true) =>
  ({ id, title: id, parentId, archived, createdAt: '2026-12-26T10:00:00.000Z' }) as unknown as SessionSummary;

describe('archiving with undo', () => {
  it('names everything the archive takes along, parents first, without what was archived before', () => {
    const all = [session('kid', 'top'), session('top'), session('grand', 'kid'), session('old', 'top', true)];
    expect(archiveSet(all, [all[1]!])).toEqual(['top', 'kid', 'grand']);
  });

  it('stops at the first failure and reports what went', async () => {
    const seen: string[] = [];
    const r = await eachUntilError(['a', 'b', 'c'], async (id) => {
      seen.push(id);
      if (id === 'b') throw new Error('disconnected');
    });
    expect(r).toEqual({ done: ['a'], error: 'disconnected' });
    expect(seen).toEqual(['a', 'b']);
  });

  it('words one, several and a partial archive', () => {
    const three = ['a', 'b', 'c'].map((id) => session(id));
    expect(archivedText([three[0]!], 1)).toBe('Archived “a”');
    expect(archivedText(three, 3)).toBe('Archived 3 sessions');
    expect(archivedText(three, 1, 'disconnected')).toBe('Archived 1 of 3 sessions. disconnected');
    expect(archivedText(three, 0, 'disconnected')).toBe('disconnected');
  });
});
