import type { GitTaskResult, SessionSummary, SessionTask } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { matchesFilter } from './list.ts';
import {
  canTrack,
  checkEvidence,
  lastHandoff,
  proposedTask,
  taskEditorState,
  taskFor,
  taskParents,
  taskProgress,
  taskRevision,
  taskRows,
  taskRowText,
} from './task.ts';

const task: SessionTask = {
  revision: 2,
  title: 'Offline trails',
  criteria: [{ text: 'Open offline', met: true, evidence: 'Airplane mode' }],
  completed: false,
  sessionIds: ['first', 'next'],
};
const chat = (id: string, patch: Partial<SessionSummary> = {}): SessionSummary => ({
  id,
  repoId: 'repo',
  worktreePath: '/repo',
  provider: 'codex',
  backend: 'codex-acp',
  title: id,
  state: 'idle',
  mode: 'accept-edits',
  origin: 'user',
  depth: 0,
  autoDelegate: false,
  createdAt: '',
  updatedAt: '',
  ...patch,
});
const first = chat('first', { task, provider: 'claude', backend: 'claude-native' });
const child = chat('child', { parentId: 'first', origin: 'hub' });
const next = chat('next', { handoffFromId: 'first' });
const other = chat('other');
const all = [first, child, next, other];

describe('tracked parent chats', () => {
  it('locks the whole draft while saving and keeps a stale draft from being resubmitted', () => {
    expect(taskEditorState(task, 2, false)).toEqual({ locked: false, canSave: true, showStale: false });
    expect(taskEditorState(task, 2, true)).toEqual({ locked: true, canSave: false, showStale: false });
    expect(taskEditorState(task, 3, true)).toEqual({ locked: true, canSave: false, showStale: false });
    expect(taskEditorState(task, 3, false)).toEqual({ locked: false, canSave: false, showStale: true });
    expect(taskEditorState({ ...task, title: ' ' }, 2, false).canSave).toBe(false);
  });

  it('only adds a different chat title to expanded task rows', () => {
    expect(taskRowText(task, task.title, false)).toBe('Task · 1/1');
    expect(taskRowText(task, 'Investigate', false)).toBe('Task · 1/1 · Investigate');
    expect(taskRowText({ ...task, completed: true }, 'Investigate', true)).toBe('Completed · 1/1');
  });

  it('shows the same task in all parents including separately opened worktrees, but never in children', () => {
    expect(canTrack(first)).toBe(true);
    expect(canTrack(child)).toBe(false);
    expect(canTrack(chat('agent', { origin: 'subagent' }))).toBe(false);
    expect(taskFor(first, all)).toBe(task);
    expect(taskFor(next, all)).toBe(task);
    expect(taskFor(child, all)).toBeUndefined();
    expect(taskFor(other, all)).toBe(task);
    expect(taskFor({ ...other, repoId: 'linked', worktreePath: '/wt', taskRepoId: 'repo' }, all)).toBe(task);
    expect(taskFor({ ...next, repoId: 'elsewhere' }, all)).toBeUndefined();
  });

  it('keeps the revision for editing, deleting and creating a replacement, ignoring stale peers', () => {
    expect(taskRevision(other)).toBe(0);
    expect(taskRevision(other, taskFor(other, all))).toBe(2);
    const deleted = { ...other, taskRevision: 3 };
    expect(taskFor(deleted, all)).toBeUndefined();
    expect(taskRevision(deleted, taskFor(deleted, all))).toBe(3);
    expect(taskRevision(other, { ...task, revision: 4 })).toBe(4);
  });

  it('does not fold independent chats when tasks merge or another parent edits the shared task', () => {
    const shared = { ...task, sessionIds: [first.id, next.id, other.id] };
    const linked = [first, next, other].map((s) => ({ ...s, task: { ...shared } }));
    const sidebar = taskRows([...linked, child], next.id, []);
    expect(sidebar.selected).toBe(next.id);
    expect(sidebar.rows.map((s) => s.id)).toEqual([first.id, next.id, other.id, child.id]);
    expect(sidebar.rows.filter((s) => s.task).map((s) => s.id)).toEqual([other.id]);
    expect(sidebar.rows[0]?.title).toBe(first.title);
    expect(lastHandoff(linked)).toBe('Claude Code → Codex · Same checkout');
  });

  it('keeps one task row across worktrees and preserves other repositories and their selection', () => {
    const worktree = { ...other, task, taskRepoId: first.repoId, repoId: 'linked', worktreePath: '/wt' };
    const separate = chat('elsewhere', { repoId: 'elsewhere', task: { ...task, sessionIds: ['elsewhere'] } });
    const sidebar = taskRows([first, { ...next, task }, worktree, separate], worktree.id, []);
    expect(sidebar.selected).toBe(worktree.id);
    expect(sidebar.rows.map((s) => s.id)).toEqual([next.id, worktree.id, separate.id]);
    expect(sidebar.rows.filter((s) => s.task).map((s) => s.id)).toEqual([next.id, separate.id]);
  });

  it('shows a retained task on one live parent in its repository after the last linked chat is deleted', () => {
    const retained = { ...task, sessionIds: [] };
    const archived = { ...first, archived: true, task: retained };
    const reopened = { ...other, repoId: 'worktree', taskRepoId: first.repoId, task: retained };
    const elsewhere = chat('elsewhere', { repoId: 'elsewhere' });
    const { rows } = taskRows([elsewhere, archived, child, reopened], null, []);
    expect(rows.filter((s) => matchesFilter(s, 'offline'))).toEqual([reopened]);
    expect(retained.sessionIds).toEqual([]);
  });

  it('keeps the open predecessor branch visible until the user leaves it', () => {
    for (const id of [first.id, child.id]) {
      const { rows, selected } = taskRows(all, id, []);
      expect(selected).toBe(id);
      expect(rows.map((s) => s.id)).toEqual(all.map((s) => s.id));
      expect(rows.filter((s) => s.task).map((s) => s.id)).toEqual([next.id]);
    }
  });

  it('shows one searchable task row on the current chat, preserving the real chat and parent IDs', () => {
    const { rows, selected } = taskRows(all, 'next', []);
    expect(rows).toEqual([{ ...next, task }, other]);
    expect(selected).toBe('next');
    expect(rows[0] && matchesFilter(rows[0], 'offline')).toBe(true);
    expect(first.task).toBe(task);
    expect(next.task).toBeUndefined();
    expect(taskProgress(task)).toBe('1 of 1 criterion met');
    expect(task.completed).toBe(false);
    expect(
      taskProgress(
        { ...task, criteria: [...task.criteria, { text: 'Map', met: false, evidence: '' }] },
        true,
      ),
    ).toBe('1/2');
  });

  it('keeps older parents with running descendants and permission or spawn requests reachable', () => {
    const pending = taskRows(all, null, ['child']);
    expect(pending.selected).toBeNull();
    expect(pending.rows.map((s) => s.id)).toEqual(['first', 'child', 'next', 'other']);
    expect(pending.rows.filter((s) => s.task).map((s) => s.id)).toEqual(['next']);
    const live = taskRows(
      [...all, chat('lane', { origin: 'subagent', parentId: child.id, state: 'running' })],
      null,
      [],
    );
    expect(live.rows[0]?.id).toBe('first');
  });

  it('keeps the archive and chooses the most recent unarchived chat', () => {
    const archived = { ...next, archived: true };
    expect(taskRows([first, archived], null, []).rows).toEqual([first, archived]);
    const old = { ...first, archived: true };
    expect(taskRows([old, next], null, []).rows.map((s) => s.id)).toEqual(['first', 'next']);
    expect(taskFor(next, [old, next])).toBe(task);
  });

  it('describes the actual handoff even if it branched from an earlier chat', () => {
    const { parents, current } = taskParents(task, new Map([next, first].map((s) => [s.id, s])));
    expect(current).toBe(next);
    expect(lastHandoff(parents)).toBe('Claude Code → Codex · Same checkout');
    expect(lastHandoff([...parents, chat('third', { handoffFromId: 'first', worktreePath: '/wt' })])).toBe(
      'Claude Code → Codex · Separate checkout',
    );
    expect(lastHandoff([next])).toBeUndefined();
  });

  it('offers evidence only from a passed checkout result and leaves decisions to the user', () => {
    const result = {
      checks: { scripts: [{ name: 'test', script: 'vitest' }], state: 'passed', automatic: false },
      branch: 'feat',
      revision: '0123456789abcd',
    } as GitTaskResult;
    expect(checkEvidence(next, result)).toBe('Codex · Checks passed · test · feat · 0123456789');
    expect(checkEvidence(next, { ...result, checks: { ...result.checks, state: 'stale' } })).toBeUndefined();
    expect(checkEvidence(next, { ...result, blocked: 'merge' })).toBeUndefined();
    expect(checkEvidence(next, undefined)).toBeUndefined();
  });
});

it('accepts a proposal at its original revision without claiming progress', () => {
  expect(proposedTask({ title: 'Search', revision: 3, criteria: ['Filter results'] })).toEqual({
    title: 'Search',
    revision: 3,
    completed: false,
    criteria: [{ text: 'Filter results', met: false, evidence: '' }],
  });
});
