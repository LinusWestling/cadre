import type { RecentRepo, SessionSummary } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { counterText, countsText, groupByRepo, isFolded } from './scope.ts';

let n = 0;
const mk = (repoId: string, o: Partial<SessionSummary> = {}): SessionSummary => {
  n += 1;
  return {
    id: `s${n}`,
    repoId,
    worktreePath: `/${repoId}`,
    provider: 'claude',
    backend: 'claude-native',
    title: `s${n}`,
    state: 'idle',
    mode: 'accept-edits',
    origin: 'user',
    depth: 0,
    autoDelegate: false,
    createdAt: `2026-01-01T00:00:${String(n).padStart(2, '0')}Z`,
    updatedAt: `2026-01-01T00:00:${String(n).padStart(2, '0')}Z`,
    ...o,
  } as SessionSummary;
};
const repos: RecentRepo[] = [
  { id: 'a', name: 'editorapp', path: '/a', lastOpenedAt: '' },
  { id: 'f', name: 'fitzap', path: '/f', lastOpenedAt: '' },
  { id: 'w', name: 'watchLocker', path: '/w', lastOpenedAt: '' },
  { id: 'p', name: 'Programmering', path: '/p', lastOpenedAt: '', kind: 'folder' },
];

describe('groupByRepo', () => {
  const sessions = [
    mk('a', { state: 'running' }),
    mk('a', { state: 'done' }),
    mk('f', { state: 'waiting' }),
    mk('f', { state: 'running' }),
    mk('w', { state: 'done' }),
    mk('w', { state: 'idle' }),
    mk('w', { state: 'done' }),
    mk('p', { state: 'running' }),
    mk('w', { state: 'running', archived: true }),
  ];
  it('counts top-level sessions per repository and leaves archived ones out', () => {
    const g = groupByRepo(sessions, repos);
    const by = Object.fromEntries(g.map((x) => [x.repoId, x]));
    expect(by.a).toMatchObject({ running: 1, needs: 0, total: 2, name: 'editorapp' });
    expect(by.f).toMatchObject({ running: 1, needs: 1, total: 2 });
    expect(by.w).toMatchObject({ running: 0, needs: 0, total: 3 });
    expect(by.p).toMatchObject({ folder: true, name: 'Programmering' });
  });
  it('orders by name, whatever is running and whichever repository is selected', () => {
    const order = groupByRepo(sessions, repos).map((g) => g.name);
    expect(order).toEqual(['editorapp', 'fitzap', 'Programmering', 'watchLocker']);
    // Activity changing (the row you clicked starts running, another finishes) does not move any heading.
    const later = sessions.map((s) => ({ ...s, state: s.repoId === 'w' ? ('running' as const) : s.state }));
    expect(groupByRepo(later, repos).map((g) => g.name)).toEqual(order);
    expect(groupByRepo([...sessions].reverse(), repos).map((g) => g.name)).toEqual(order);
  });
  it('names groups with repoLabel, so a generic or clashing name carries its parent', () => {
    const rs: RecentRepo[] = [
      { id: 'x', name: 'app', path: '/dev/proj/app', lastOpenedAt: '' },
      { id: 'y', name: 'fitzap', path: '/dev/fitzap', lastOpenedAt: '' },
    ];
    expect(groupByRepo([mk('x'), mk('y')], rs).map((g) => g.name)).toEqual(['fitzap', 'proj/app']);
  });
  it('counts a permission request as needs-you, and an idle parent with a working child as running', () => {
    const parent = mk('a', { state: 'idle' });
    const kid = mk('a', { state: 'running', parentId: parent.id, depth: 1 });
    const blocked = mk('a', { state: 'running' });
    const g = groupByRepo([parent, kid, blocked], repos, new Set([blocked.id]))[0];
    expect(g).toMatchObject({ running: 1, needs: 1, total: 2 });
  });
  it('counts login-needed as needs-you without counting it as running', () => {
    const g = groupByRepo([mk('a', { state: 'login-needed' })], repos)[0];
    expect(g).toMatchObject({ needs: 1, running: 0 });
  });
  it('names an unknown repository instead of dropping it', () => {
    expect(groupByRepo([mk('zzz')], repos)[0]?.name).toBe('Unknown repository');
  });
});

describe('counterText', () => {
  it('counts active sessions and sub-agents over every non-archived one in the repository', () => {
    const parent = mk('a', { state: 'idle' });
    const kid = mk('a', { state: 'running', parentId: parent.id, depth: 1 });
    const done = mk('a', { state: 'done' });
    const waiting = mk('a', { state: 'waiting' });
    const gone = mk('a', { state: 'running', archived: true });
    const g = groupByRepo([parent, kid, done, waiting, gone], repos)[0];
    expect(g).toMatchObject({ active: 2 });
    expect(g && counterText(g)).toBe('2/4');
  });
});

describe('countsText', () => {
  it('reads like the heading: running, needs you, else the number of sessions', () => {
    expect(countsText({ running: 1, needs: 1, total: 4 })).toBe('1 running · 1 needs you');
    expect(countsText({ running: 2, needs: 0, total: 4 })).toBe('2 running');
    expect(countsText({ running: 0, needs: 3, total: 4 })).toBe('3 needs you');
    expect(countsText({ running: 0, needs: 0, total: 3 })).toBe('3 sessions');
    expect(countsText({ running: 0, needs: 0, total: 1 })).toBe('1 session');
  });
});

describe('isFolded', () => {
  const g = (o: Partial<ReturnType<typeof groupByRepo>[number]> = {}) => ({
    repoId: 'x',
    name: 'x',
    folder: false,
    sessions: [],
    running: 0,
    needs: 0,
    total: 1,
    active: 0,
    updatedAt: '',
    ...o,
  });
  it('folds a repository with nothing active, but not the one the window is in', () => {
    expect(isFolded(g(), {})).toBe(true);
    expect(isFolded(g(), {}, { current: 'x' })).toBe(false);
    expect(isFolded(g({ running: 1 }), {})).toBe(false);
  });
  it('keeps a needs-you repository open by default (it shows in the heading when folded by hand)', () => {
    expect(isFolded(g({ needs: 1 }), {})).toBe(false);
    expect(isFolded(g({ needs: 1 }), { x: { open: false, revealedFor: null } })).toBe(true);
  });
  it("keeps the user's choice even while the selected session sits in the group", () => {
    const s = mk('x');
    expect(isFolded(g({ sessions: [s] }), { x: { open: false, revealedFor: s.id } })).toBe(true);
    expect(isFolded(g({ sessions: [s] }), { x: { open: true, revealedFor: null } })).toBe(false);
  });
  it('shows a group revealed for the session selected from elsewhere', () => {
    const s = mk('x');
    expect(isFolded(g({ sessions: [s] }), { x: { open: true, revealedFor: s.id } })).toBe(false);
  });
});

describe('groupByRepo with sub-agents', () => {
  it('leaves sub-agents out of the list and out of the counter', () => {
    const parent = mk('a', { state: 'running' });
    const sub = mk('a', { state: 'running', origin: 'subagent', parentId: parent.id, depth: 1 });
    const g = groupByRepo([parent, sub], repos)[0];
    expect(g?.sessions.map((s) => s.id)).toEqual([parent.id]);
    expect(g?.sessions.some((s) => s.origin === 'subagent')).toBe(false);
    expect(g && counterText(g)).toBe('1/1');
  });

  it('counts an idle session with a running sub-agent as active and as running', () => {
    const parent = mk('a', { state: 'idle' });
    const sub = mk('a', { state: 'running', origin: 'subagent', parentId: parent.id, depth: 1 });
    const g = groupByRepo([parent, sub], repos)[0];
    expect(g).toMatchObject({ running: 1, needs: 0, total: 1, active: 1 });
    expect(g && counterText(g)).toBe('1/1');
  });

  it('never lists a sub-agent whose session is archived, not even as a group of its own', () => {
    const gone = mk('a', { state: 'done', archived: true });
    const sub = mk('a', { state: 'running', origin: 'subagent', parentId: gone.id, depth: 1 });
    expect(groupByRepo([gone, sub], repos)).toEqual([]);
    const other = mk('a', { state: 'idle' });
    const g = groupByRepo([gone, sub, other], repos)[0];
    expect(g?.sessions.map((s) => s.id)).toEqual([other.id]);
    expect(g).toMatchObject({ running: 0, total: 1, active: 0 });
  });

  it('counts hub children as sessions of their own', () => {
    const parent = mk('a', { state: 'running' });
    const hub = mk('a', { state: 'running', origin: 'hub', parentId: parent.id, depth: 1 });
    const g = groupByRepo([parent, hub], repos)[0];
    expect(g?.sessions.map((s) => s.id)).toEqual([parent.id, hub.id]);
    expect(g && counterText(g)).toBe('2/2');
  });
});
