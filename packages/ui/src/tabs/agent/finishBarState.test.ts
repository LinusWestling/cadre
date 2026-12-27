import type { ChatItem, GitTaskResult, PreviewItem, SessionSummary, WorktreeInfo } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import {
  canFinish,
  checkRun,
  ciLabel,
  mergeTarget,
  newestOutput,
  readyTaskResult,
  resultStatus,
  reviewPrompt,
  reviewTarget,
  taskCheckout,
  taskContext,
  turnOutcome,
} from './finishBarState.ts';

const session = { state: 'done', origin: 'user' } as const;
const worktree: WorktreeInfo = {
  path: '/repo.wt/task',
  branch: 'task',
  head: 'abcd',
  isMain: false,
  locked: false,
  changed: 3,
  ahead: 1,
  baseBranch: 'main',
  repoId: 'worktree',
};
const image = (path: string, mtimeMs: number, patch: Partial<PreviewItem> = {}): PreviewItem => ({
  id: path,
  path,
  mtimeMs,
  kind: 'image',
  size: 12,
  origin: 'agent-output',
  repoId: 'worktree',
  sessionId: 'session',
  ...patch,
});

describe('finish bar', () => {
  it('requires an ended turn with no approval, running children or usage-paused children', () => {
    expect(canFinish(session, false, [])).toBe(true);
    expect(canFinish({ ...session, state: 'running' }, false, [])).toBe(false);
    expect(canFinish({ ...session, state: 'paused' }, false, [])).toBe(false);
    expect(canFinish({ ...session, origin: 'subagent' }, false, [])).toBe(false);
    expect(canFinish({ ...session, archived: true }, false, [])).toBe(false);
    expect(canFinish(session, true, [])).toBe(false);
    expect(canFinish(session, false, [{ state: 'running' } as SessionSummary])).toBe(false);
    expect(canFinish(session, false, [{ state: 'paused', usagePause: {} } as SessionSummary])).toBe(false);
  });

  const task: GitTaskResult = {
    branch: 'task',
    base: 'main',
    head: 'abcd',
    files: 1,
    additions: 2,
    deletions: 1,
    dirty: true,
    partial: false,
    revision: 'r',
    firstPath: 'file.txt',
    published: false,
    checks: { scripts: [{ name: 'test', script: 'vitest' }], state: 'passed', automatic: false },
  };
  const main = { ...worktree, isMain: true, repoId: 'main', path: '/repo', branch: 'main' };

  it('only shows known branch, commit and preview counts for a task', () => {
    expect(taskContext(worktree, 2)).toBe('task · 1 commit ahead · 2 previews');
    expect(taskContext({ ...main, ahead: 0 }, 1)).toBe('main · 1 preview');
    expect(taskContext(undefined)).toBe('');
  });

  it('finds both the main checkout and a linked checkout, even with no local changes', () => {
    const clean = { ...main, changed: 0, ahead: 0 };
    expect(taskCheckout([worktree, clean], '/repo/')).toBe(clean);
    expect(taskCheckout([worktree, clean], worktree.path)).toBe(worktree);
    expect(taskCheckout([worktree, clean], '/other')).toBeUndefined();
  });

  it('keeps stopped and failed turns separate from finished and verified, including CLI idle states', () => {
    const stopped = { kind: 'system', code: 'stopped' } as ChatItem;
    const prompt = { kind: 'user', delivery: 'sent' } as ChatItem;
    expect(turnOutcome({ state: 'stopped' }, [])).toBe('Interrupted');
    expect(turnOutcome({ state: 'idle', statusLine: 'stopped' }, [])).toBe('Interrupted');
    expect(turnOutcome({ state: 'idle', interruptedAt: 'time' }, [])).toBe('Interrupted');
    expect(turnOutcome({ state: 'idle', statusLine: 'error · your turn' }, [])).toBe('Error');
    expect(turnOutcome({ state: 'error' }, [])).toBe('Error');
    expect(turnOutcome(session, [prompt, stopped])).toBe('Interrupted');
    expect(turnOutcome(session, [{ kind: 'user', delivery: 'unconfirmed' } as ChatItem])).toBe('Interrupted');
    expect(turnOutcome(session, [prompt, { kind: 'system', code: 'prompt-not-sent' } as ChatItem])).toBe(
      'Interrupted',
    );
    const marker = { kind: 'system', code: 'prompt-not-sent', at: '2026-01-01T10:00:00Z' } as ChatItem;
    expect(turnOutcome(session, [{ ...prompt, sentAt: '2026-01-01T10:00:01Z' } as ChatItem, marker])).toBe(
      'Finished',
    );
    expect(turnOutcome(session, [{ ...prompt, sentAt: '2026-01-01T09:59:59Z' } as ChatItem, marker])).toBe(
      'Interrupted',
    );
    expect(turnOutcome(session, [stopped, prompt])).toBe('Finished');
    expect(resultStatus('Interrupted', task).label).toBe('Interrupted');
    expect(resultStatus('Error', task).label).toBe('Error');
    expect(resultStatus('Finished', task).label).toBe('Verified');
    expect(resultStatus('Finished', undefined).label).toBe('Finished');
    expect(resultStatus('Finished', task, true).label).toBe('Finished');
    expect(resultStatus('Finished', { ...task, checks: { ...task.checks, state: 'stale' } }).label).toBe(
      'Finished',
    );
    expect(resultStatus('Finished', { ...task, checks: { ...task.checks, state: 'failed' } }).label).toBe(
      'Checks failed',
    );
    expect(resultStatus('Finished', { ...task, blocked: 'Conflict' }).label).toBe('Finished');
  });

  it('waits for a fresh checkout result before offering task review or check evidence', () => {
    const loaded = { data: task, loading: false, error: undefined };
    expect(readyTaskResult(undefined)).toBeUndefined();
    expect(readyTaskResult({ ...loaded, loading: true })).toBeUndefined();
    expect(readyTaskResult({ ...loaded, error: new Error('Unavailable') })).toBeUndefined();
    expect(readyTaskResult(loaded)).toBe(task);
  });

  it('uses the comparison base for committed changes, and actual status paths for changes in place', () => {
    expect(reviewTarget('wt', task)).toEqual({ repoId: 'wt', branch: 'task', base: 'main' });
    expect(reviewTarget('main', { ...task, base: null })).toEqual({ paths: ['file.txt'], side: 'unstaged' });
    expect(reviewPrompt(task)).toContain('merge base of HEAD and "main"');
    expect(reviewPrompt(task)).toContain('Do not edit files');
    expect(reviewPrompt({ ...task, base: null, head: null })).toContain('empty tree');
  });

  it('offers merge only for a matching linked checkout, base and target with a real diff', () => {
    expect(mergeTarget(worktree, task, [main])).toBe(main);
    expect(mergeTarget(main, task, [main])).toBeUndefined();
    expect(mergeTarget(worktree, task, [])).toBeUndefined();
    expect(mergeTarget(worktree, { ...task, files: 0 }, [main])).toBeUndefined();
    expect(mergeTarget(worktree, { ...task, branch: 'other' }, [main])).toBeUndefined();
    expect(mergeTarget(worktree, { ...task, base: null }, [main])).toBeUndefined();
  });

  it('labels CI with its own scope if the checkout has moved on', () => {
    const pr = {
      number: 7,
      head: 'abcd',
      base: 'main',
      ci: 'passed',
      url: 'https://example.test/7',
    } as const;
    expect(ciLabel(pr, task)).toBe('CI passed on committed changes');
    expect(ciLabel(pr, { ...task, head: 'ef01' })).toBe('CI passed on abcd');
    expect(ciLabel(pr, { ...task, dirty: false })).toBe('CI passed');
  });

  it('offers only the newest output attributed to this session in the same checkout', () => {
    const previews = [
      image('other.png', 10, { sessionId: 'other' }),
      image('old.png', 2),
      image('elsewhere.png', 20, { repoId: 'main' }),
      image('new.png', 3),
    ];
    expect(newestOutput(previews, 'worktree', 'session')?.path).toBe('new.png');
    expect(newestOutput(previews, 'main', 'session')?.path).toBe('elsewhere.png');
    expect(newestOutput(previews, 'worktree', 'none')).toBeUndefined();
  });
});

it('shows completion only after a running check passes at the same revision', () => {
  const run = checkRun(null, 'a', 'running');
  expect(checkRun(run, 'a', 'passed')).toBe('a');
  expect(checkRun(null, 'a', 'passed')).toBeNull();
  expect(checkRun(run, 'b', 'passed')).toBeNull();
  for (const state of ['cancelled', 'failed', 'stale', 'unrun'] as const)
    expect(checkRun(run, 'a', state)).toBeNull();
});

it('reveals evidence on a successful retry after a failed check', () => {
  const running = checkRun(null, 'a', 'running');
  const failed = checkRun(running, 'a', 'failed');
  expect(checkRun(failed, 'a', 'passed')).toBeNull();
  const retry = checkRun(failed, 'a', 'running');
  expect(checkRun(retry, 'a', 'passed')).toBe('a');
});
