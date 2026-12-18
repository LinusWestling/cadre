import type { GitTaskResult, SessionSummary, SessionTask } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { matchesFilter } from './list.ts';
import {
  canTrack,
  checkEvidence,
  lastHandoff,
  taskFor,
  taskParents,
  taskProgress,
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
  it('only adds a different chat title to expanded task rows', () => {
    expect(taskRowText(task, task.title, false)).toBe('Task · 1/1');
    expect(taskRowText(task, 'Investigate', false)).toBe('Task · 1/1 · Investigate');
    expect(taskRowText({ ...task, completed: true }, 'Investigate', true)).toBe('Completed · 1/1');
  });

  it('only offers tracking to parents, and resolves the same task from either parent', () => {
    expect(canTrack(first)).toBe(true);
    expect(canTrack(child)).toBe(false);
    expect(canTrack(chat('agent', { origin: 'subagent' }))).toBe(false);
    expect(taskFor(first, all)).toBe(task);
    expect(taskFor(next, all)).toBe(task);
    expect(taskFor(child, all)).toBeUndefined();
    expect(taskFor(other, all)).toBeUndefined();
    expect(taskFor({ ...next, repoId: 'elsewhere' }, all)).toBeUndefined();
  });

  it('shows one searchable task row on the current chat, preserving the real chat and parent IDs', () => {
    const { rows, selected } = taskRows(all, 'first', []);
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
    const pending = taskRows(all, 'first', ['child']);
    expect(pending.selected).toBe('first');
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
