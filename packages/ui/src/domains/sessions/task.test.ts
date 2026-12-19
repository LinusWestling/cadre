import type { GitTaskResult, SessionSummary, SessionTask } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { matchesFilter } from './list.ts';
import {
  canTrack,
  checkEvidence,
  copyPrompt,
  lastHandoff,
  offerDrafts,
  proposedTask,
  taskEditorState,
  taskFor,
  taskMilestone,
  taskParents,
  taskRevision,
  taskRows,
  taskRowText,
  taskStatus,
  taskUpdateKey,
  verificationDraft,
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

  it('separates the pin from chat names and distinguishes verified, complete and completed early', () => {
    expect(taskRowText(task)).toBe('Ready to finish · 1 of 1 verified');
    expect(taskRowText({ ...task, completed: true })).toBe('Completed · 1 of 1 verified');
    const open = { ...task, criteria: [...task.criteria, { text: 'Map', met: false, evidence: '' }] };
    expect(taskRowText(open)).toBe('Task · 1 of 2 verified');
    expect(taskRowText({ ...open, completed: true })).toBe('Completed · 1 of 2 verified');
    expect(taskStatus(open).next?.text).toBe('Map');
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
    const sidebar = taskRows([...linked, child]);
    expect(sidebar.map((s) => s.id)).toEqual([first.id, next.id, other.id, child.id]);
    expect(sidebar.filter((s) => s.task).map((s) => s.id)).toEqual([other.id]);
    expect(sidebar[0]?.title).toBe(first.title);
    expect(lastHandoff(linked)).toBe('Claude Code → Codex · Same checkout');
  });

  it('keeps one task row across worktrees and preserves other repositories and their selection', () => {
    const worktree = { ...other, task, taskRepoId: first.repoId, repoId: 'linked', worktreePath: '/wt' };
    const separate = chat('elsewhere', { repoId: 'elsewhere', task: { ...task, sessionIds: ['elsewhere'] } });
    const sidebar = taskRows([first, { ...next, task }, worktree, separate]);
    expect(sidebar.map((s) => s.id)).toEqual([first.id, next.id, worktree.id, separate.id]);
    expect(sidebar.filter((s) => s.task).map((s) => s.id)).toEqual([next.id, separate.id]);
  });

  it('shows a retained task on one live parent in its repository after the last linked chat is deleted', () => {
    const retained = { ...task, sessionIds: [] };
    const archived = { ...first, archived: true, task: retained };
    const reopened = { ...other, repoId: 'worktree', taskRepoId: first.repoId, task: retained };
    const elsewhere = chat('elsewhere', { repoId: 'elsewhere' });
    const rows = taskRows([elsewhere, archived, child, reopened]);
    expect(rows.filter((s) => matchesFilter(s, 'offline'))).toEqual([reopened]);
    expect(retained.sessionIds).toEqual([]);
  });

  it('pins once on the current chat without hiding any predecessor, request, working child or independent chat', () => {
    const busy = chat('lane', { origin: 'subagent', parentId: child.id, state: 'running' });
    const waiting = chat('needs', { origin: 'hub', parentId: first.id, state: 'waiting' });
    const sessions = [...all, busy, waiting];
    const rows = taskRows(sessions);
    expect(rows.map((s) => [s.id, s.parentId, s.title, s.state])).toEqual(
      sessions.map((s) => [s.id, s.parentId, s.title, s.state]),
    );
    expect(rows.filter((s) => matchesFilter(s, 'offline'))).toEqual([{ ...next, task }]);
    expect(first.task).toBe(task);
    expect(next.task).toBeUndefined();
  });

  it('a newer deletion hides the pin while older parent summaries catch up', () => {
    const rows = taskRows([first, { ...next, taskRevision: 3 }]);
    expect(rows.some((s) => s.task)).toBe(false);
    expect(first.task).toBe(task);
  });

  it('keeps the pin accessible with only archived links and another unlinked chat', () => {
    const archived = { ...first, archived: true };
    const rows = taskRows([archived, other]);
    expect(rows.filter((s) => s.task)).toEqual([{ ...other, task }]);
    expect(task.sessionIds).toEqual(['first', 'next']);
  });

  it('keeps the archive and chooses the most recent unarchived chat', () => {
    const archived = { ...next, archived: true };
    expect(taskRows([first, archived])).toEqual([first, archived]);
    const old = { ...first, archived: true };
    expect(taskRows([old, next]).map((s) => s.id)).toEqual(['first', 'next']);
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

describe('repository task actions', () => {
  const text = `First line\n${'α'.repeat(450)}\nLast line`;
  const criterion = { text, met: false, evidence: 'private note' };
  const expanded = { ...task, revision: 3, criteria: [...task.criteria, criterion] };
  it('copies exactly one stored multiline criterion including the final character, without toggling or including evidence', async () => {
    const writes: string[] = [];
    const clipboard = {
      writeText: async (value: string) => {
        writes.push(value);
      },
    };
    await copyPrompt(criterion, clipboard);
    expect(writes).toEqual([text]);
    expect(criterion.met).toBe(false);
    expect(criterion.evidence).toBe('private note');
    const verified = { ...criterion, met: true };
    await copyPrompt(verified, clipboard);
    expect(writes).toEqual([text, text]);
    expect(verified.met).toBe(true);
    await expect(copyPrompt(criterion, undefined)).rejects.toThrow(/unavailable/);
    await expect(
      copyPrompt(criterion, {
        writeText: async () => {
          throw new Error('denied');
        },
      }),
    ).rejects.toThrow(/Could not copy/);
  });
  it('restores edited suggestions only to their own chat, including conflict history', () => {
    const offer = { id: 'offer', revision: 0, title: 'Search', criteria: ['Filter'] };
    const edited = { offer, draft: task, history: [proposedTask({ ...offer, title: 'My draft' })] };
    offerDrafts.save(first.id, edited);
    expect(offerDrafts.get(other.id)).toBeUndefined();
    expect(offerDrafts.get(first.id)).toEqual(edited);
    offerDrafts.clear(first.id, { ...edited, draft: proposedTask(offer) });
    expect(offerDrafts.get(first.id)).toEqual(edited);
    offerDrafts.clear(first.id, edited);
    expect(offerDrafts.get(first.id)).toBeUndefined();
  });

  it('keeps the unsent draft and appends the first outstanding criterion exactly once', () => {
    const prompt = verificationDraft('My draft  ', text);
    expect(prompt).toContain('My draft  \n\nPlease verify');
    expect(prompt.endsWith(text)).toBe(true);
    expect(verificationDraft(prompt, text)).toBe(prompt);
    expect(verificationDraft('', text)).toMatch(/^Please verify/);
  });
  it('keeps the original indexes for duplicate labels when splitting by verification', () => {
    const rows = taskStatus({
      ...expanded,
      criteria: [...expanded.criteria, { ...criterion, met: true }, criterion],
    });
    expect(rows.open.map((r) => r.index)).toEqual([1, 3]);
    expect(rows.verified.map((r) => r.index)).toEqual([0, 2]);
    expect(rows.next).toBe(criterion);
    expect(rows.ready).toBe(false);
  });
  it('previews additions from the offered revision without disturbing evidence or claiming progress', () => {
    const proposal = proposedTask({ title: task.title, revision: task.revision, criteria: [text] }, task);
    expect(proposal.criteria[0]).toEqual(task.criteria[0]);
    expect(proposal.criteria[1]).toEqual({ ...criterion, evidence: '' });
    expect(task.criteria).toHaveLength(1);
    expect(taskStatus(proposal).progress).toBe('1 of 2 verified');
    expect(taskEditorState(proposal, 3, false).canSave).toBe(false);
    expect(taskEditorState({ ...proposal, criteria: [] }, 2, false).canSave).toBe(false);
  });
  it('retires a milestone on the next transcript item or optimistic send, but not a streaming update', () => {
    const current = [{ id: 'reply' }];
    const key = taskUpdateKey(current, []);
    expect(taskUpdateKey([{ id: 'reply' }], [])).toBe(key);
    expect(taskUpdateKey([...current, { id: 'followup' }], [])).not.toBe(key);
    expect(taskUpdateKey(current, [{ id: 'pending:1' }])).not.toBe(key);
  });

  it('shows a completion receipt only on the transition, never on load or another completed revision', () => {
    const done = { ...task, revision: 3, completed: true };
    expect(taskMilestone(task, done)?.label).toBe('Task completed');
    expect(taskMilestone(undefined, done)).toBeUndefined();
    expect(taskMilestone(done, { ...done, revision: 4, sessionIds: [] })).toBeUndefined();
    expect(taskMilestone(done, { ...done, revision: 4, criteria: expanded.criteria })).toBeUndefined();
  });

  it('does not announce a verification when removing an open duplicate shifts a verified row', () => {
    const duplicate = { ...expanded, criteria: [criterion, { ...criterion, met: true }] };
    expect(
      taskMilestone(duplicate, { ...duplicate, revision: 4, criteria: duplicate.criteria.slice(1) }),
    ).toBeUndefined();
  });

  it('reports observed additions and verification without inventing milestones on load or handoff', () => {
    expect(taskMilestone(undefined, task)).toBeUndefined();
    expect(taskMilestone(task, { ...task, revision: 3, sessionIds: [] })).toBeUndefined();
    expect(taskMilestone(task, expanded)).toEqual({ label: 'Added to task', detail: text });
    expect(
      taskMilestone(expanded, {
        ...expanded,
        revision: 4,
        criteria: [...task.criteria, { ...criterion, met: true }],
      }),
    ).toEqual({ label: 'Verified', detail: text });
    expect(taskMilestone({ ...task, completed: true }, { ...task, revision: 3 })?.label).toBe(
      'Task reopened',
    );
  });
});
