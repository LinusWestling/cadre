import type { PermissionRequest, SessionSummary, SpawnRequest } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { islandOf, islandPanelKey, justFinished, workingIds } from './island.ts';

const session = (id: string, over: Partial<SessionSummary> = {}): SessionSummary =>
  ({
    id,
    title: id,
    state: 'idle',
    archived: false,
    origin: 'user',
    provider: 'claude',
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
    ...over,
  }) as SessionSummary;
const perm = (id: string, sessionId: string, createdAt = '2026-12-15T10:00:00.000Z') =>
  ({
    id,
    sessionId,
    createdAt,
    title: id,
    kind: 'shell',
    detail: {},
    options: [],
  }) as unknown as PermissionRequest;
const spawn = (id: string, parentSessionId: string, state: string) =>
  ({ id, parentSessionId, state, createdAt: '2026-12-15T10:00:00.000Z' }) as unknown as SpawnRequest;
const island = (over: Partial<Parameters<typeof islandOf>[0]>) =>
  islandOf({ sessions: [], perms: [], spawns: [], finished: new Set(), ...over });

describe('islandOf', () => {
  it('is absent when nothing happens', () => {
    expect(island({})).toBeNull();
    expect(island({ sessions: [session('a')] })).toBeNull();
  });

  it('puts a request before a finished session, and that before working agents', () => {
    const sessions = [
      session('run', { state: 'running' }),
      session('end'),
      session('ask', { state: 'running' }),
    ];
    const finished = new Set(['end']);
    expect(island({ sessions, finished, perms: [perm('p', 'ask')] })).toMatchObject({
      state: 'need',
      label: 'Needs you · ask',
      count: 1,
    });
    expect(island({ sessions, finished })).toMatchObject({ state: 'done', label: 'Finished · end' });
    expect(island({ sessions })).toMatchObject({ state: 'run', label: '2 agents working', count: 2 });
  });

  it('answers the oldest request first', () => {
    const r = island({
      sessions: [session('a'), session('b')],
      perms: [perm('new', 'a', '2026-12-15T11:00:00.000Z'), perm('old', 'b')],
    });
    expect(r).toMatchObject({ label: '2 need you', asks: [{ id: 'old' }, { id: 'new' }] });
  });

  it("opens the parent for a sub-agent's request and names the sub-agent", () => {
    const sessions = [
      session('parent', { state: 'running' }),
      session('sub', { parentId: 'parent', origin: 'subagent' }),
    ];
    expect(island({ sessions, perms: [perm('p', 'sub')] })).toMatchObject({
      asks: [{ session: { id: 'parent' }, subagent: 'sub' }],
    });
  });

  it('skips requests of unknown and archived sessions, and queued spawns', () => {
    const sessions = [session('old', { archived: true }), session('a')];
    const spawns = [spawn('q', 'a', 'queued')];
    expect(island({ sessions, spawns, perms: [perm('1', 'gone'), perm('2', 'old')] })).toBeNull();
    expect(island({ sessions, spawns: [spawn('w', 'a', 'pending')] })).toMatchObject({
      state: 'need',
      count: 1,
    });
  });

  it('counts a session that waits on a dialog in its terminal, once', () => {
    const waiting = session('a', { state: 'waiting' });
    expect(island({ sessions: [waiting] })).toMatchObject({
      state: 'need',
      count: 1,
      label: 'Needs you · a',
    });
    expect(island({ sessions: [waiting], perms: [perm('p', 'a')] })).toMatchObject({ count: 1 });
    expect(island({ sessions: [waiting], spawns: [spawn('q', 'a', 'queued')] })).toMatchObject({
      state: 'run',
    });
  });

  it('surfaces login-needed as attention, never as working', () => {
    expect(island({ sessions: [session('a', { state: 'login-needed' })] })).toMatchObject({
      state: 'need',
      label: 'Needs you · a',
      count: 1,
    });
  });

  it('shows a parent that needs a login although its own CLI sub-agent still waits', () => {
    const sessions = [
      session('a', { state: 'login-needed' }),
      session('sub', { parentId: 'a', origin: 'subagent', state: 'waiting' }),
    ];
    expect(island({ sessions })).toMatchObject({ state: 'need', count: 1 });
  });

  it('does not count sub-agents as agents of their own', () => {
    const sessions = [
      session('parent', { state: 'running' }),
      session('sub', { parentId: 'parent', origin: 'subagent', state: 'running' }),
    ];
    expect(island({ sessions })).toMatchObject({ label: '1 agent working' });
  });

  it('says so when the session stopped with an error, and drops one that works again', () => {
    const finished = new Set(['a']);
    expect(island({ sessions: [session('a', { state: 'error' })], finished })).toMatchObject({
      label: 'Stopped · a',
      failed: true,
    });
    expect(island({ sessions: [session('a', { state: 'running' })], finished })).toMatchObject({
      state: 'run',
    });
  });
});

describe('justFinished', () => {
  it('reports top-level sessions that were working and ended', () => {
    const before = workingIds([
      session('a', { state: 'running' }),
      session('b', { state: 'running' }),
      session('child', { state: 'running', parentId: 'a', origin: 'hub' }),
      session('idle'),
    ]);
    expect([...before]).toEqual(['a', 'b']);
    const now = [
      session('a'),
      session('b', { state: 'running' }),
      session('child', { parentId: 'a' }),
      session('idle'),
    ];
    expect(justFinished(before, now)).toEqual(['a']);
  });
});

it('disarms the open panel when the oldest request changes, even for the same session', () => {
  const sessions = [session('s')];
  const first = perm('a', 's'),
    next = perm('b', 's');
  const key = islandPanelKey(island({ sessions, perms: [first] }));
  expect(islandPanelKey(island({ sessions, perms: [first, next] }))).toBe(key);
  expect(islandPanelKey(island({ sessions, perms: [next] }))).not.toBe(key);
});
