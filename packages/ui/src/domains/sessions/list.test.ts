import type { SessionSummary } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import {
  agentLabel,
  autoResumeText,
  buildTree,
  childKind,
  cleanLine,
  countTitle,
  elapsedShort,
  formatAgo,
  keeps,
  kindsText,
  lampOf,
  matchesFilter,
  parentActivity,
  showRowStatus,
  showsCounter,
  statusText,
  subCounts,
  toneOf,
} from './list.ts';

const mk = (id: string, o: Partial<SessionSummary> = {}): SessionSummary => ({
  id,
  repoId: 'r',
  worktreePath: '/r',
  provider: 'claude',
  backend: 'claude-native',
  title: id,
  state: 'idle',
  mode: 'accept-edits',
  origin: 'user',
  depth: 0,
  autoDelegate: false,
  createdAt: `2026-01-01T00:00:${id.length < 10 ? '0' : ''}${id.length}Z`,
  updatedAt: '2026-01-01T00:00:00Z',
  ...o,
});

describe('buildTree', () => {
  // Shape of a real data dir: Testing (root) with Explore, then "New session" (root) with its own sub-agents.
  const list = [
    mk('a-testing', { createdAt: '2026-01-01T00:00:01Z' }),
    mk('b-explore', {
      parentId: 'a-testing',
      origin: 'subagent',
      depth: 1,
      createdAt: '2026-01-01T00:00:02Z',
    }),
    mk('c-new', { createdAt: '2026-01-01T00:00:03Z' }),
    mk('d-gp1', { parentId: 'c-new', origin: 'subagent', depth: 1, createdAt: '2026-01-01T00:00:04Z' }),
    mk('e-gp2', { parentId: 'c-new', origin: 'subagent', depth: 1, createdAt: '2026-01-01T00:00:05Z' }),
  ];
  it('keeps a root a root and nests its own sub-agents under it only', () => {
    const t = buildTree(list);
    expect(t.roots.map((s) => s.id)).toEqual(['a-testing', 'c-new']);
    expect(t.kids.get('a-testing')?.map((s) => s.id)).toEqual(['b-explore']);
    expect(t.kids.get('c-new')?.map((s) => s.id)).toEqual(['d-gp1', 'e-gp2']);
  });
  it('treats a child of a missing parent as a root', () => {
    expect(buildTree([mk('x', { parentId: 'gone' })]).roots.map((s) => s.id)).toEqual(['x']);
  });
});

describe('subCounts', () => {
  it('counts active of total, archived children left out', () => {
    const t = buildTree([
      mk('p'),
      mk('c1', { parentId: 'p', state: 'running' }),
      mk('c2', { parentId: 'p', state: 'waiting' }),
      mk('c3', { parentId: 'p', state: 'done' }),
      mk('c4', { parentId: 'p', state: 'done' }),
      mk('c5', { parentId: 'p', state: 'running', archived: true }),
    ]);
    expect(subCounts(t, 'p', new Set(['c2']))).toMatchObject({ total: 4, active: 2, needs: true });
    expect(countTitle(2, 4, '1 sub-session, 3 sub-agents')).toBe(
      '2 of 4 active · 1 sub-session, 3 sub-agents',
    );
    expect(countTitle(0, 1)).toBe('0 of 1 active');
  });

  it('counts the sub-agents a sub-session runs, on its own row and on its parent’s', () => {
    const t = buildTree([
      mk('p'),
      mk('hub', { parentId: 'p', origin: 'hub', state: 'idle' }),
      mk('a1', { parentId: 'hub', origin: 'subagent', state: 'running' }),
      mk('a2', { parentId: 'hub', origin: 'subagent', state: 'done' }),
    ]);
    expect(subCounts(t, 'hub')).toMatchObject({ total: 2, active: 1, kinds: '2 sub-agents' });
    expect(subCounts(t, 'p')).toMatchObject({ total: 3, active: 1 });
  });
});

describe('showsCounter', () => {
  const main = mk('p');
  const sub = mk('h', { parentId: 'p', origin: 'hub' });
  const agent = (parentId: string, state: SessionSummary['state']) =>
    mk(`agent-of-${parentId}`, { parentId, origin: 'subagent', state });
  const counts = (list: SessionSummary[], id: string, perms?: Set<string>) =>
    subCounts(buildTree(list), id, perms);
  it('a main session with only sub-agents has no counter, also while they run', () => {
    const c = counts([main, agent('p', 'running')], 'p');
    expect(c.active).toBe(1);
    expect(showsCounter(main, c, false)).toBe(false);
  });
  it('a sub-session has one while its sub-agents run, its parent because of the sub-session', () => {
    const list = [main, sub, agent('h', 'running')];
    expect(showsCounter(sub, counts(list, 'h'), false)).toBe(true);
    expect(showsCounter(main, counts(list, 'p'), true)).toBe(true);
  });
  it('a sub-session listed at the top, as its parent is archived, keeps its counter', () => {
    const list = [sub, agent('h', 'running')];
    expect(buildTree(list).roots.map((s) => s.id)).toEqual(['h']);
    expect(showsCounter(sub, counts(list, 'h'), false)).toBe(true);
  });
  it('a sub-session without running sub-agents has none, unless one needs the user', () => {
    const list = [sub, agent('h', 'done')];
    expect(showsCounter(sub, counts(list, 'h'), false)).toBe(false);
    expect(showsCounter(sub, counts(list, 'h', new Set(['agent-of-h'])), false)).toBe(true);
  });
});

describe('labels', () => {
  it('shows model and effort, falls back to the provider', () => {
    expect(agentLabel({ provider: 'claude', model: 'claude-opus-5-5', effort: 'high' })).toBe(
      'Opus 5.5 · high',
    );
    expect(agentLabel({ provider: 'claude', model: 'opus' })).toBe('Opus');
    expect(agentLabel({ provider: 'claude' })).toBe('Claude Code · default');
    expect(
      agentLabel({ provider: 'kimi', model: 'kimi-code/kimi-for-coding' }, [
        { id: 'kimi-code/kimi-for-coding', label: 'K2.8 Preview' },
      ]),
    ).toBe('K2.8 Preview');
    expect(agentLabel({ provider: 'kimi', model: 'kimi-code/kimi-for-coding' })).toBe('kimi-for-coding');
  });
  it('formats ages', () => {
    const now = Date.parse('2026-01-02T12:00:00Z');
    expect(formatAgo('2026-01-02T11:59:50Z', now)).toBe('now');
    expect(formatAgo('2026-01-02T11:36:00Z', now)).toBe('24m');
    expect(formatAgo('2026-01-02T09:00:00Z', now)).toBe('3h');
    expect(formatAgo('2026-01-01T09:00:00Z', now)).toBe('yesterday');
  });
  it('filters on title and recent commands', () => {
    const s = mk('x', { recent: [{ id: '1', title: 'npx vitest run', status: 'completed', at: '' }] });
    expect(matchesFilter(s, 'vitest')).toBe(true);
    expect(matchesFilter(s, 'nope')).toBe(false);
    expect(matchesFilter(s, '')).toBe(true);
  });
});

describe('sub-session or sub-agent', () => {
  it('a hub child is a sub-session, a CLI sub-agent is a sub-agent', () => {
    expect(childKind(mk('a', { origin: 'hub', parentId: 'p' }))).toBe('session');
    expect(childKind(mk('b', { origin: 'subagent', parentId: 'p' }))).toBe('agent');
    expect(
      kindsText([
        mk('a', { origin: 'hub' }),
        mk('b', { origin: 'subagent' }),
        mk('c', { origin: 'subagent' }),
      ]),
    ).toBe('1 sub-session, 2 sub-agents');
    expect(kindsText([mk('b', { origin: 'subagent' })])).toBe('1 sub-agent');
  });
});

describe('parent follows its children', () => {
  const t = buildTree([
    mk('p', { state: 'idle' }),
    mk('a1', { parentId: 'p', origin: 'subagent', state: 'running' }),
    mk('a2', { parentId: 'p', origin: 'subagent', state: 'starting' }),
    mk('a3', { parentId: 'p', origin: 'subagent', state: 'done' }),
    mk('a4', { parentId: 'a3', origin: 'subagent', state: 'running' }),
  ]);
  it('idle parent with running children is working', () => {
    const c = subCounts(t, 'p');
    expect(c).toMatchObject({ total: 4, active: 3, working: 3, waiting: 0 });
    expect(parentActivity({ state: 'idle' }, c)).toEqual({ text: '3 sub-agents working', tone: 'run' });
    expect(parentActivity({ state: 'done' }, c)?.tone).toBe('run');
  });
  it('a waiting child turns it amber', () => {
    const c = subCounts(t, 'p', new Set(['a1']));
    expect(parentActivity({ state: 'idle' }, c)).toEqual({ text: '1 needs you', tone: 'need' });
  });
  it('a login-needed child needs the user without counting as active work', () => {
    const counts = subCounts(
      buildTree([mk('p'), mk('login', { parentId: 'p', state: 'login-needed' })]),
      'p',
    );
    expect(counts).toMatchObject({ active: 0, waiting: 1 });
    expect(parentActivity({ state: 'idle' }, counts)).toEqual({ text: '1 needs you', tone: 'need' });
  });
  it('shows a stopping child separately from working and permission waits', () => {
    const stopping = mk('c', { parentId: 'p', state: 'running', statusLine: 'stopping' });
    const counts = subCounts(buildTree([mk('p'), stopping]), 'p', new Set(['c']));
    expect(counts).toMatchObject({ active: 1, working: 0, waiting: 0, stopping: 1 });
    expect(parentActivity({ state: 'idle' }, counts)).toEqual({
      text: '1 sub-session stopping',
      tone: 'run',
    });
  });
  it('keeps a paused task’s usage notice even with running children', () => {
    const task = { title: 'Update', revision: 1, sessionIds: ['p'], criteria: [], completed: false };
    expect(parentActivity({ state: 'paused', task }, subCounts(t, 'p'))).toBeNull();
  });
  it('speaks for itself when running, errored, archived or childless', () => {
    const c = subCounts(t, 'p');
    expect(parentActivity({ state: 'running' }, c)).toBeNull();
    expect(parentActivity({ state: 'error' }, c)).toBeNull();
    expect(parentActivity({ state: 'idle', archived: true }, c)).toBeNull();
    expect(parentActivity({ state: 'idle' }, subCounts(buildTree([mk('x')]), 'x'))).toBeNull();
  });
});

describe('row text', () => {
  it('keeps pause, error and attention notices visible on collapsed task rows', () => {
    for (const state of ['paused', 'error', 'waiting', 'login-needed'] as const) {
      expect(showRowStatus(true, state, toneOf({ state }, false))).toBe(true);
    }
    expect(showRowStatus(true, 'idle', 'need')).toBe(true);
    expect(showRowStatus(true, 'idle', '')).toBe(false);
    expect(showRowStatus(true, 'running', 'run')).toBe(false);
    expect(showRowStatus(false, 'running', 'run')).toBe(true);
  });

  it('cleans tool-call status lines and times commands', () => {
    expect(cleanLine('Bash(cd /a/b && npm run build)')).toBe('npm run build');
    expect(cleanLine('Idle')).toBe('Idle');
    expect(elapsedShort('2026-01-01T00:00:00Z', Date.parse('2026-01-01T00:02:10Z'))).toBe('2m');
    expect(elapsedShort('2026-01-01T00:00:00Z', Date.parse('2026-01-01T00:00:08Z'))).toBe('8s');
  });
});

describe('row tone and status', () => {
  it('tones: a pending permission or waiting needs you, running and starting run, error is bad', () => {
    expect(toneOf({ state: 'idle' }, true)).toBe('need');
    expect(toneOf({ state: 'waiting' }, false)).toBe('need');
    expect(toneOf({ state: 'login-needed' }, false)).toBe('need');
    expect(toneOf({ state: 'starting' }, false)).toBe('run');
    expect(toneOf({ state: 'error' }, false)).toBe('bad');
    expect(toneOf({ state: 'done' }, false)).toBe('');
    // Every row has a lamp: a quiet one when nothing is happening, never none.
    expect(lampOf('need', false)).toBe('need');
    expect(lampOf('run', true)).toBe('run');
    expect(lampOf('', false)).toBe('idle');
    expect(lampOf('', true)).toBe('done');
  });
  it('status text says archived, stopping, needs you (in its own worktree) and cleans status lines', () => {
    const p = mk('p');
    const reset = '2026-12-12T11:12:00Z';
    expect(
      statusText(
        mk('p', { state: 'paused', usagePause: { at: reset, resetsAt: reset, windowId: 'session' } }),
        true,
      ),
    ).toEqual({
      text: `Paused · usage limit until ${new Date(reset).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`,
      cls: 'need',
    });
    expect(statusText(mk('a', { archived: true }), true)).toEqual({ text: 'Archived', cls: '' });
    expect(statusText(mk('a', { statusLine: 'stopping' }), false).text).toBe('Stopping…');
    expect(statusText(mk('c', { parentId: 'p' }), true, p)).toEqual({ text: 'needs you', cls: 'need' });
    expect(statusText(mk('c', { worktreePath: '/r.wt/x' }), true, p).text).toBe('needs you · worktree');
    expect(statusText(mk('l', { state: 'login-needed' }), false)).toEqual({
      text: 'Login needed',
      cls: 'need',
    });
    expect(statusText(mk('e', { state: 'error', statusLine: 'signed out' }), false)).toEqual({
      text: 'signed out',
      cls: 'bad',
    });
    expect(statusText(mk('e', { state: 'error' }), false)).toEqual({ text: 'stopped', cls: 'bad' });
    expect(statusText(mk('r', { state: 'running', statusLine: 'Bash(npm test)' }), false).text).toBe(
      'npm test',
    );
    expect(statusText(mk('s', { statusLine: 'own sub-agent' }), false).text).toBe('Idle');
    expect(statusText(mk('d', { state: 'done' }), false).text).toBe('Done');
  });
  it('shows the armed resume time only on a paused top-level session', () => {
    const autoResumeAt = new Date(2026, 0, 1, 14, 5).toISOString();
    const usagePause = { windowId: 'session', at: autoResumeAt };
    expect(autoResumeText(mk('p', { state: 'paused', usagePause, autoResumeAt }))).toBe('Resumes at 14:05');
    expect(autoResumeText(mk('p', { state: 'idle', usagePause, autoResumeAt }))).toBeNull();
    expect(autoResumeText(mk('p', { state: 'paused', autoResumeAt }))).toBeNull();
    expect(autoResumeText(mk('c', { parentId: 'p', state: 'paused', usagePause, autoResumeAt }))).toBeNull();
  });
});

describe('filter keeps', () => {
  it('keeps a session whose descendant matches', () => {
    const t = buildTree([mk('p', { title: 'Parent' }), mk('k', { parentId: 'p', title: 'Lint fix' })]);
    expect(keeps(t, mk('p', { title: 'Parent' }), 'lint')).toBe(true);
    expect(keeps(t, mk('p', { title: 'Parent' }), 'zzz')).toBe(false);
  });
});
