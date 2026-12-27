import { expect, it } from 'vitest';
import { sessionSelection } from './sessionSelection.ts';

const chat = { id: 'a', repoId: 'repo', updatedAt: '2026-12-27' };
const archived = { ...chat, archived: true };
const other = { ...chat, id: 'b' };

it('shows the draft with no sidebar selection as soon as the open chat becomes archived', () => {
  expect(sessionSelection([archived, other], 'repo', chat, 'a')).toBe('draft');
});

it('keeps the chat on a failed archive or when another chat was archived', () => {
  expect(sessionSelection([chat], 'repo', chat, 'a')).toBe(chat);
  expect(sessionSelection([archived, other], 'repo', other, 'b')).toBe(other);
});

it('allows explicit archive browsing but skips archived chats on repository restore', () => {
  expect(sessionSelection([archived], 'repo', archived, 'a')).toBe(archived);
  expect(sessionSelection([archived], 'repo', null, 'a')).toBeNull();
  expect(sessionSelection([archived, other], 'repo', null, 'a')).toBe(other);
});
