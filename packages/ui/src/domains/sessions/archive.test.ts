import type { SessionSummary } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { deletionSet, descendants, finishedChildren, groupArchived, liveInSubtree } from './archive.ts';
import { finishedRows } from './lanes.ts';

const mk = (id: string, o: Partial<SessionSummary> = {}): SessionSummary =>
  ({
    id,
    repoId: 'r',
    worktreePath: '/w',
    provider: 'claude',
    backend: 'claude-native',
    title: id,
    state: 'idle',
    mode: 'ask',
    depth: 0,
    autoDelegate: false,
    createdAt: id,
    updatedAt: id,
    ...o,
  }) as SessionSummary;

describe('archive grouping', () => {
  it('splits archived sessions from the active tree, keeping order', () => {
    const list = [
      mk('a'),
      mk('b', { archived: true }),
      mk('c', { parentId: 'a' }),
      mk('d', { archived: true }),
    ];
    const g = groupArchived(list);
    expect(g.active.map((s) => s.id)).toEqual(['a', 'c']);
    expect(g.archived.map((s) => s.id)).toEqual(['b', 'd']);
  });

  it('finishedChildren: only finished direct children without running work below', () => {
    const list = [
      mk('p', { state: 'running' }),
      mk('done', { parentId: 'p', state: 'done' }),
      mk('idle', { parentId: 'p', state: 'idle' }),
      mk('run', { parentId: 'p', state: 'running' }),
      mk('gone', { parentId: 'p', state: 'done', archived: true }),
      mk('busyParent', { parentId: 'p', state: 'done' }),
      mk('busyKid', { parentId: 'busyParent', state: 'waiting' }),
      mk('paused', { parentId: 'p', state: 'paused' }),
      mk('pausedParent', { parentId: 'p', state: 'done' }),
      mk('pausedKid', { parentId: 'pausedParent', state: 'paused' }),
      mk('login', { parentId: 'p', state: 'login-needed' }),
    ];
    expect(finishedChildren(list, 'p').map((s) => s.id)).toEqual(['done', 'idle']);
    expect(finishedChildren(list, 'nobody')).toEqual([]);
  });

  it('finishedRows: a running sub-agent keeps its session out, and is no row itself', () => {
    const list = [
      mk('p', { state: 'running' }),
      mk('hub', { parentId: 'p', origin: 'hub', state: 'idle' }),
      mk('agent', { parentId: 'hub', origin: 'subagent', state: 'running' }),
      mk('other', { parentId: 'p', origin: 'hub', state: 'done' }),
      mk('own', { parentId: 'p', origin: 'subagent', state: 'done' }),
    ];
    expect(finishedRows(list, 'p').map((s) => s.id)).toEqual(['other']);
  });

  it('liveInSubtree lists what archiving would stop', () => {
    const list = [mk('p', { state: 'idle' }), mk('k', { parentId: 'p', state: 'running' })];
    expect(liveInSubtree(list, list[0] as SessionSummary).map((s) => s.id)).toEqual(['k']);
    expect(descendants(list, 'p').map((s) => s.id)).toEqual(['k']);
  });
});

describe('deletionSet', () => {
  it('takes archived sessions with everything below them', () => {
    const all = [
      mk('p', { archived: true }),
      mk('c', { parentId: 'p', archived: true }),
      mk('g', { parentId: 'c', archived: true }),
      mk('x', { archived: true }),
    ];
    expect([...deletionSet(all, ['p'])].sort()).toEqual(['c', 'g', 'p']);
  });
  it('skips sessions that are not archived or have an active session below', () => {
    const all = [mk('a'), mk('p', { archived: true }), mk('c', { parentId: 'p' }), mk('gone')];
    expect(deletionSet(all, ['a', 'p', 'missing']).size).toBe(0);
  });
});
