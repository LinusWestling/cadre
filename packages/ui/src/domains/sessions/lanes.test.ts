import type {
  ChatItem,
  PermissionRequest,
  SessionState,
  SessionSummary,
  ToolCall,
  ToolKind,
  ToolStatus,
} from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import {
  anchorPermissions,
  type ChatEntry,
  capLanes,
  claimPermissions,
  isSubagent,
  type LaneSession,
  type LanesItem,
  laneAxis,
  laneSessions,
  laneSpan,
  laneSteps,
  lanesTitle,
  laneTicks,
  laneTime,
  laneTone,
  ownSubagents,
  sidebarAnchor,
  sidebarSessions,
  subsTarget,
  withLanes,
} from './lanes.ts';

const at = (s: number): string => new Date(Date.UTC(2026, 11, 9, 10, 0, 0) + s * 1000).toISOString();

const session = (id: string, o: Partial<SessionSummary> = {}): SessionSummary => ({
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
  createdAt: at(0),
  updatedAt: at(0),
  ...o,
});

const user = (id: string, s: number, extra: Partial<Extract<ChatItem, { kind: 'user' }>> = {}): ChatItem => ({
  kind: 'user',
  id,
  at: at(s),
  text: id,
  source: 'desktop',
  ...extra,
});
const agent = (id: string, s: number, text = id): ChatItem => ({ kind: 'agent', id, at: at(s), text });
const note = (id: string, s: number, code?: string): ChatItem => ({
  kind: 'system',
  id,
  at: at(s),
  level: 'info',
  text: id,
  ...(code ? { code } : {}),
});
const tool = (
  id: string,
  s: number,
  kind: ToolKind,
  status: ToolStatus = 'completed',
  extra: Partial<ToolCall> = {},
): ChatItem => ({
  kind: 'tool',
  id,
  at: at(s),
  toolCall: { id, sessionId: 's', kind, title: kind, status, startedAt: at(s), ...extra },
});
const perm = (id: string, sessionId: string, o: Partial<PermissionRequest> = {}): PermissionRequest => ({
  id,
  sessionId,
  title: 'Run npm test',
  kind: 'shell',
  detail: { command: 'npm test' },
  options: [],
  source: 'acp',
  createdAt: at(0),
  ...o,
});
const lane = (s: SessionSummary, depth = 0): LaneSession => ({ s, depth });
const l = (id: string, state: SessionState): LaneSession => lane(session(id, { state }));
const board = (entries: ChatEntry[]): LanesItem | undefined =>
  entries.find((e): e is LanesItem => e.kind === 'lanes');
const boards = (entries: ChatEntry[]): LanesItem[] =>
  entries.filter((e): e is LanesItem => e.kind === 'lanes');
const ids = (entries: ChatEntry[]): string[] => entries.map((e) => e.id);

describe('isSubagent', () => {
  it('knows a sub-agent from a sub-session', () => {
    expect(isSubagent(session('a', { origin: 'subagent' }))).toBe(true);
    expect(isSubagent(session('b', { origin: 'hub' }))).toBe(false);
    expect(isSubagent(session('c', { origin: 'user' }))).toBe(false);
  });
});

describe('subsTarget', () => {
  const sub = (id: string, state: SessionState) => session(id, { parentId: 'p', origin: 'subagent', state });
  it('prefers a working child, else the newest', () => {
    const list = [sub('old', 'done'), sub('busy', 'running'), sub('new', 'done')];
    expect(subsTarget(list, 'p', true)?.id).toBe('busy');
    expect(subsTarget([sub('old', 'done'), sub('new', 'done')], 'p', true)?.id).toBe('new');
    expect(subsTarget([{ ...sub('old', 'done'), archived: true }], 'p', true)).toBeUndefined();
    expect(subsTarget(list, undefined, true)).toBeUndefined();
  });
  it('opens the lane of a sub-agent, its transcript without lanes, and a sub-session itself', () => {
    expect(subsTarget([sub('s', 'running')], 'p', true)?.opens).toBe('lane');
    expect(subsTarget([sub('s', 'running')], 'p', false)?.opens).toBe('transcript');
    const hub = session('h', { parentId: 'p', origin: 'hub' });
    expect(subsTarget([hub], 'p', true)?.opens).toBe('lane');
    expect(subsTarget([hub], 'p', false)?.opens).toBe('session');
  });
});

describe('sidebarSessions', () => {
  it('lists top-level sessions and hub sub-sessions, but not sub-agents', () => {
    const parent = session('parent');
    const sub = session('sub', { origin: 'subagent', parentId: 'parent' });
    const hub = session('hub', { origin: 'hub', parentId: 'parent' });
    const top = session('top');
    expect(sidebarSessions([parent, sub, hub, top]).map((s) => s.id)).toEqual(['parent', 'hub', 'top']);
  });

  it('keeps a sub-agent whose parent is gone, or it would be lost', () => {
    const orphan = session('orphan', { origin: 'subagent', parentId: 'gone' });
    const rootless = session('rootless', { origin: 'subagent' });
    expect(sidebarSessions([orphan, rootless]).map((s) => s.id)).toEqual(['orphan', 'rootless']);
  });
});

describe('sidebarAnchor', () => {
  it('points a nested sub-agent at the nearest session that is not a sub-agent', () => {
    const top = session('top');
    const mid = session('mid', { origin: 'subagent', parentId: 'top' });
    const leaf = session('leaf', { origin: 'subagent', parentId: 'mid' });
    const byId = new Map([top, mid, leaf].map((s) => [s.id, s]));
    expect(sidebarAnchor('leaf', byId)).toBe('top');
    expect(sidebarAnchor('mid', byId)).toBe('top');
    expect(sidebarAnchor('top', byId)).toBe('top');
  });

  it('leaves a hub child and an unknown id where they are', () => {
    const parent = session('parent');
    const hub = session('hub', { origin: 'hub', parentId: 'parent' });
    const byId = new Map([
      [parent.id, parent],
      [hub.id, hub],
    ]);
    expect(sidebarAnchor('hub', byId)).toBe('hub');
    expect(sidebarAnchor('nope', byId)).toBe('nope');
  });

  it('does not hang on a parent cycle', () => {
    const a = session('a', { origin: 'subagent', parentId: 'b' });
    const b = session('b', { origin: 'subagent', parentId: 'a' });
    const byId = new Map([
      [a.id, a],
      [b.id, b],
    ]);
    expect(['a', 'b']).toContain(sidebarAnchor('a', byId));
  });
});

describe('anchorPermissions', () => {
  it('keeps the same object when the session is already the sidebar row', () => {
    const p = perm('p1', 'parent');
    const byId = new Map([['parent', session('parent')]]);
    expect(anchorPermissions([p], byId)[0]).toBe(p);
  });

  it("moves a sub-agent's request to the row it runs in", () => {
    const parent = session('parent');
    const sub = session('sub', { origin: 'subagent', parentId: 'parent' });
    const byId = new Map([
      [parent.id, parent],
      [sub.id, sub],
    ]);
    const p = perm('p1', 'sub');
    const out = anchorPermissions([p], byId)[0];
    expect(out).not.toBe(p);
    expect(out?.id).toBe('p1');
    expect(out?.sessionId).toBe('parent');
  });
});

describe('laneSessions', () => {
  it('lists the sub-agents under a session with their depth', () => {
    const top = session('top');
    const a = session('a', { origin: 'subagent', parentId: 'top', createdAt: at(2) });
    const b = session('b', { origin: 'subagent', parentId: 'top', createdAt: at(1) });
    const deep = session('deep', { origin: 'subagent', parentId: 'a', createdAt: at(3) });
    expect(laneSessions([top, a, b, deep], 'top').map((l) => [l.s.id, l.depth])).toEqual([
      ['b', 0],
      ['a', 0],
      ['deep', 1],
    ]);
  });

  it('keeps archived ones and lists sessions started through the hub, not other children', () => {
    const top = session('top');
    const archived = session('archived', { origin: 'subagent', parentId: 'top', archived: true });
    const hub = session('hub', { origin: 'hub', parentId: 'top' });
    const inHub = session('inHub', { origin: 'subagent', parentId: 'hub' });
    const own = session('own', { origin: 'user', parentId: 'top' });
    expect(laneSessions([top, archived, hub, inHub, own], 'top').map((l) => [l.s.id, l.depth])).toEqual([
      ['archived', 0],
      ['hub', 0],
      ['inHub', 1],
    ]);
  });

  it('does not loop on a cycle', () => {
    const a = session('a', { origin: 'subagent', parentId: 'b' });
    const b = session('b', { origin: 'subagent', parentId: 'a' });
    expect(laneSessions([a, b], 'a').map((l) => l.s.id)).toEqual(['b']);
  });
});

describe('ownSubagents', () => {
  it("leaves out what a hub session among the lanes started: its requests belong to that session's chat", () => {
    const all = [
      session('p'),
      session('a', { parentId: 'p', origin: 'subagent' }),
      session('b', { parentId: 'a', origin: 'subagent' }),
      session('h', { parentId: 'p', origin: 'hub' }),
      session('s', { parentId: 'h', origin: 'subagent' }),
    ];
    const ids = (id: string) => ownSubagents(laneSessions(all, id), id).map((s) => s.id);
    expect(laneSessions(all, 'p').map((l) => l.s.id)).toContain('s');
    expect(ids('p')).toEqual(['a', 'b']);
    expect(ids('h')).toEqual(['s']);
  });
});

describe('withLanes', () => {
  it('returns the same array when there are no sub-agents', () => {
    const items = [user('u1', 0)];
    expect(withLanes(items, [])).toBe(items);
  });

  it('puts one board in the turn that started the sub-agent', () => {
    const items = [user('u1', 0), agent('a1', 2)];
    const out = withLanes(items, [lane(session('sub', { origin: 'subagent', createdAt: at(1) }))]);
    expect(ids(out)).toEqual(['u1', 'lanes:sub', 'a1']);
    expect(board(out)?.turnAt).toBe(at(0));
    expect(board(out)?.lanes.map((l) => l.s.id)).toEqual(['sub']);
  });

  it('gives one board per turn', () => {
    const items = [user('u1', 0), agent('a1', 1), user('u2', 10), agent('a2', 12)];
    const out = withLanes(items, [
      lane(session('sub1', { origin: 'subagent', createdAt: at(2) })),
      lane(session('sub2', { origin: 'subagent', createdAt: at(11) })),
    ]);
    const bs = boards(out);
    expect(bs).toHaveLength(2);
    expect(bs[0]?.turnAt).toBe(at(0));
    expect(bs[1]?.turnAt).toBe(at(10));
    expect(bs[1]?.lanes.map((l) => l.s.id)).toEqual(['sub2']);
  });

  it('keeps a nested sub-agent with the one that started it', () => {
    const items = [user('u1', 0), agent('a1', 2)];
    const out = withLanes(items, [
      lane(session('sub', { origin: 'subagent', createdAt: at(1) })),
      lane(session('deep', { origin: 'subagent', createdAt: at(1.5) }), 1),
    ]);
    const bs = boards(out);
    expect(bs).toHaveLength(1);
    expect(bs[0]?.lanes.map((l) => [l.s.id, l.depth])).toEqual([
      ['sub', 0],
      ['deep', 1],
    ]);
  });

  it('counts a queued message from the moment the agent received it', () => {
    const items = [
      user('u1', 0),
      agent('a1', 1),
      user('q', 2, { delivery: 'sent', sentAt: at(10) }),
      agent('a2', 11),
    ];
    const out = withLanes(items, [lane(session('sub', { origin: 'subagent', createdAt: at(12) }))]);
    expect(board(out)?.turnAt).toBe(at(10));
  });

  it('starts a turn at a task-notification', () => {
    const items = [user('u1', 0), agent('a1', 1), note('s1', 5, 'task-notification'), agent('a2', 6)];
    const out = withLanes(items, [lane(session('sub', { origin: 'subagent', createdAt: at(7) }))]);
    expect(board(out)?.turnAt).toBe(at(5));
  });

  it('never puts the board above the message that began its turn', () => {
    const items = [user('u1', 0), agent('a1', 5), user('u2', 10), agent('a2', 15)];
    const out = withLanes(items, [lane(session('sub', { origin: 'subagent', createdAt: at(2) }))]);
    expect(ids(out)).toEqual(['u1', 'lanes:sub', 'a1', 'u2', 'a2']);
  });

  it('drops the agent row that says the same as the lane, by id and by title', () => {
    const items = [
      user('u1', 0),
      tool('t1', 1, 'agent', 'completed', { childSessionId: 'sub', title: 'Sub-agent: Explore' }),
      tool('t2', 2, 'agent', 'completed', { title: 'Read the docs' }),
      tool('t3', 3, 'other', 'completed', { title: 'Read file.ts' }),
    ];
    const out = withLanes(items, [
      lane(session('sub', { origin: 'subagent', title: 'Explore', createdAt: at(1) })),
      lane(session('docs', { origin: 'subagent', title: 'Read the docs', createdAt: at(2) })),
    ]);
    const left = ids(out);
    expect(left).not.toContain('t1');
    expect(left).not.toContain('t2');
    expect(left).toContain('t3');
  });

  it('keeps a running call whose own sub-agent has not begun', () => {
    const items = [
      user('u1', 0),
      tool('t1', 1, 'agent', 'completed', { title: 'Agent(Explore)' }),
      tool('t2', 5, 'agent', 'running', { title: 'Agent(Explore new API)' }),
      tool('t3', 6, 'agent', 'running', { title: 'Agent(Explore)' }),
    ];
    const out = withLanes(items, [
      lane(session('sub', { origin: 'subagent', title: 'Explore', createdAt: at(1) })),
    ]);
    expect(ids(out)).toEqual(['u1', 'lanes:sub', 't2', 't3']);
  });

  it('puts a board before a queued message that was delivered after it', () => {
    const queued = { ...user('u2', 1), sentAt: at(20) } as ChatItem;
    const out = withLanes(
      [user('u1', 0), agent('a1', 5), queued, agent('a2', 30)],
      [lane(session('sub', { origin: 'subagent', createdAt: at(15) }))],
    );
    expect(ids(out)).toEqual(['u1', 'a1', 'lanes:sub', 'u2', 'a2']);
  });

  it('keeps failed, waiting and unrelated agent rows', () => {
    const items = [
      user('u1', 0),
      tool('t1', 1, 'agent', 'failed', { childSessionId: 'sub', title: 'Explore' }),
      tool('t2', 2, 'agent', 'awaiting-permission', { childSessionId: 'sub', title: 'Explore' }),
      tool('t3', 3, 'agent', 'completed', { childSessionId: 'other', title: 'Explore' }),
    ];
    const out = withLanes(items, [
      lane(session('sub', { origin: 'subagent', title: 'Explore', createdAt: at(1) })),
    ]);
    expect(ids(out).sort()).toEqual(['lanes:sub', 't1', 't2', 't3', 'u1']);
  });

  it('still shows the board when the transcript is empty', () => {
    const out = withLanes([], [lane(session('sub', { origin: 'subagent', createdAt: at(1) }))]);
    expect(out).toHaveLength(1);
    expect(board(out)?.turnAt).toBe(at(1));
  });
});

describe('laneSteps', () => {
  it('gives every tool call a step of its kind', () => {
    const items = [
      tool('t1', 1, 'search', 'completed', { title: 'Grep(foo)' }),
      tool('t2', 2, 'fetch', 'completed', { title: 'https://example.com' }),
      tool('t3', 3, 'read', 'completed', { title: 'Read(a.ts)' }),
      tool('t4', 4, 'edit', 'completed', { title: 'Edit(b.ts)' }),
      tool('t5', 5, 'execute', 'completed', { title: 'Bash(npm test)' }),
      tool('t6', 6, 'other', 'completed', { title: 'Custom' }),
    ];
    const steps = laneSteps(items);
    expect(steps.map((s) => s.kind)).toEqual(['search', 'search', 'read', 'edit', 'run', 'other']);
    expect(steps.find((s) => s.id === 't5')?.mono).toBe(true);
    expect(steps.find((s) => s.id === 't3')?.mono).toBe(false);
  });

  it('leaves a running step open', () => {
    const steps = laneSteps([tool('t1', 1, 'read', 'running')]);
    expect(steps[0]?.end).toBeUndefined();
  });

  it('closes the unfinished step of a finished session', () => {
    const items = [tool('t1', 1, 'read', 'running'), agent('a1', 5)];
    const steps = laneSteps(items, [], false);
    expect(steps[0]?.end).toBe(Date.parse(at(5)));
  });

  it('draws the waiting step from the permission request, not from the tool row', () => {
    const p = perm('p1', 's', { toolCallId: 't1', createdAt: at(2) });
    const steps = laneSteps([tool('t1', 1, 'execute', 'awaiting-permission')], [p]);
    expect(steps).toHaveLength(1);
    expect(steps[0]?.kind).toBe('wait');
    expect(steps[0]?.id).toBe('p1');
    expect(steps[0]?.text).toBe('npm test');
    expect(steps[0]?.mono).toBe(true);
  });

  it('keeps the awaiting tool row when no request points at it', () => {
    const p = perm('p1', 's', { toolCallId: 'other', createdAt: at(2) });
    const steps = laneSteps([tool('t1', 1, 'execute', 'awaiting-permission')], [p]);
    expect(steps.map((s) => s.id)).toEqual(['t1', 'p1']);
    expect(steps[0]?.kind).toBe('wait');
  });

  it('hides the TodoWrite row', () => {
    expect(laneSteps([tool('t1', 1, 'other', 'completed', { title: 'TodoWrite(3 tasks)' })])).toHaveLength(0);
  });

  it('skips what it cannot read the date of', () => {
    expect(laneSteps([tool('t1', 1, 'read', 'completed', { startedAt: 'not a date' })])).toHaveLength(0);
    expect(laneSteps([], [perm('p1', 's', { createdAt: 'not a date' })])).toHaveLength(0);
  });

  it('marks a failed call', () => {
    expect(laneSteps([tool('t1', 1, 'read', 'failed')])[0]?.failed).toBe(true);
    expect(laneSteps([tool('t2', 1, 'read')])[0]?.failed).toBe(false);
  });

  it('sorts the steps by the time they started', () => {
    const steps = laneSteps([tool('t2', 5, 'read'), tool('t1', 1, 'read')]);
    expect(steps.map((s) => s.id)).toEqual(['t1', 't2']);
  });
});

describe('laneSpan', () => {
  it('ends an archived lane at its last item, not at its updatedAt', () => {
    const s = session('sub', {
      origin: 'subagent',
      state: 'done',
      createdAt: at(0),
      updatedAt: at(600),
    });
    const items = [tool('t1', 10, 'read', 'completed', { endedAt: at(20) })];
    const span = laneSpan(s, items);
    expect(span.start).toBe(Date.parse(at(0)));
    expect(span.end).toBe(Date.parse(at(20)));
  });

  it('leaves a running lane open', () => {
    const s = session('sub', { origin: 'subagent', state: 'running', createdAt: at(0) });
    expect(laneSpan(s, [tool('t1', 10, 'read')]).end).toBeUndefined();
  });
});

describe('laneAxis', () => {
  it('cuts a long lead down to a fifth of the lane', () => {
    const axis = laneAxis(0, [{ start: 100_000, end: 200_000 }], 300_000);
    expect(axis.from).toBe(80_000);
    expect(axis.to).toBe(200_000);
  });

  it('keeps a short lead', () => {
    const axis = laneAxis(90_000, [{ start: 100_000, end: 200_000 }], 300_000);
    expect(axis.from).toBe(90_000);
    expect(axis.to).toBe(200_000);
  });

  it('never draws a zero or negative length', () => {
    const axis = laneAxis(100_000, [{ start: 100_000, end: 100_000 }], 100_000);
    expect(axis.to).toBeGreaterThan(axis.from);
  });

  it('falls back to the turn when there are no lanes', () => {
    expect(laneAxis(1_000, [], 2_000)).toEqual({ from: 1_000, to: 2_000 });
  });
});

describe('laneTicks', () => {
  it('starts at zero, climbs, and never gives more than seven labels', () => {
    for (const ms of [1_000, 60_000, 3_600_000, 3 * 86_400_000]) {
      const ticks = laneTicks(ms);
      expect(ticks[0]).toBe(0);
      expect(ticks.length).toBeLessThanOrEqual(7);
      for (let i = 1; i < ticks.length; i += 1) {
        expect(ticks[i]).toBeGreaterThan(ticks[i - 1] ?? 0);
      }
    }
  });
});

describe('laneTime', () => {
  it('writes short labels', () => {
    expect(laneTime(0)).toBe('0s');
    expect(laneTime(59_000)).toBe('59s');
    expect(laneTime(60_000)).toBe('1m');
    expect(laneTime(90_000)).toBe('1m 30s');
    expect(laneTime(65 * 60_000)).toBe('1h 05m');
    expect(laneTime(-5_000)).toBe('0s');
  });
});

describe('laneTone', () => {
  it('names the state of a lane', () => {
    expect(laneTone(session('a', { state: 'running' }), false)).toBe('run');
    expect(laneTone(session('b', { state: 'starting' }), false)).toBe('run');
    expect(laneTone(session('c', { state: 'waiting' }), false)).toBe('need');
    expect(laneTone(session('d', { state: 'running' }), true)).toBe('need');
    expect(laneTone(session('e', { state: 'error' }), false)).toBe('bad');
    expect(laneTone(session('f', { state: 'stopped' }), false)).toBe('bad');
    expect(laneTone(session('g', { state: 'idle' }), false)).toBe('');
    expect(laneTone(session('h', { state: 'done' }), false)).toBe('');
  });
});

describe('lanesTitle', () => {
  it('counts the sub-agents, in the singular and in the plural', () => {
    expect(lanesTitle([l('a', 'running')], new Set())).toBe('1 sub-agent working');
    expect(lanesTitle([l('a', 'running'), l('b', 'running')], new Set())).toBe('2 sub-agents working');
  });

  it('calls them agents when one is a session of its own', () => {
    const hub = lane(session('h', { origin: 'hub', state: 'running' }));
    expect(lanesTitle([hub, l('a', 'running')], new Set())).toBe('2 agents working');
  });

  it('says how many of them work', () => {
    expect(lanesTitle([l('a', 'running'), l('b', 'done')], new Set())).toBe('1 of 2 sub-agents working');
  });

  it('says who needs you', () => {
    expect(lanesTitle([l('a', 'waiting')], new Set())).toBe('1 sub-agent working · 1 needs you');
    expect(lanesTitle([l('a', 'running')], new Set(['a']))).toBe('1 sub-agent working · 1 needs you');
  });

  it('says when they are stopped', () => {
    expect(lanesTitle([l('a', 'stopped')], new Set())).toBe('1 sub-agent · 1 stopped');
  });

  it('does not count a stopped one as finished', () => {
    expect(lanesTitle([l('a', 'error'), l('b', 'done')], new Set())).toBe(
      '1 of 2 sub-agents finished · 1 stopped',
    );
  });

  it('does not call one that is paused on a plan limit finished', () => {
    expect(laneTone(session('p', { state: 'paused' }), false)).toBe('bad');
    expect(lanesTitle([l('a', 'paused')], new Set())).toBe('1 sub-agent · 1 paused');
    expect(lanesTitle([l('a', 'paused'), l('b', 'done')], new Set())).toBe(
      '1 of 2 sub-agents finished · 1 paused',
    );
  });

  it('says when they are finished', () => {
    expect(lanesTitle([l('a', 'done'), l('b', 'done')], new Set())).toBe('2 sub-agents finished');
  });
});

describe('capLanes', () => {
  it('keeps every live lane, even above the cap', () => {
    const lanes = [l('a', 'running'), l('b', 'running'), l('c', 'running')];
    expect(capLanes(lanes, 2).map((x) => x.s.id)).toEqual(['a', 'b', 'c']);
  });

  it('keeps the order', () => {
    const lanes = [l('a', 'done'), l('b', 'running'), l('c', 'done'), l('d', 'running')];
    expect(capLanes(lanes, 3).map((x) => x.s.id)).toEqual(['a', 'b', 'd']);
  });

  it('hands back a copy when there is nothing to cut', () => {
    const lanes = [l('a', 'done')];
    expect(capLanes(lanes, 5)).toEqual(lanes);
    expect(capLanes(lanes, 5)).not.toBe(lanes);
  });
});

describe('edge cases found while testing', () => {
  it('does not call a lane finished while it needs the user', () => {
    const lane = { s: { id: 'a', state: 'done', origin: 'subagent' } as never, depth: 0 };
    expect(lanesTitle([lane], new Set(['a']))).toBe('1 sub-agent working · 1 needs you');
  });

  it('ends a completed call whose end cannot be read', () => {
    const at = '2026-12-09T10:00:01.000Z';
    const toolCall = {
      id: 't',
      sessionId: 's',
      kind: 'read',
      title: 'read',
      status: 'completed',
      startedAt: at,
      endedAt: 'x',
    };
    const [step] = laneSteps([{ kind: 'tool', id: 't', at, toolCall } as never], [], false);
    expect(step?.end).toBe(Date.parse(at));
  });
});

describe('claimPermissions', () => {
  const call = (id: string, status: string) =>
    ({ kind: 'tool', id, at: '', toolCall: { id, status } }) as never;
  const req = (id: string, sessionId: string, toolCallId?: string) =>
    ({ id, sessionId, toolCallId }) as never;

  it("moves a request filed under the parent to the sub-agent's step that waits for it", () => {
    const perms = [req('p1', 'parent', 't1'), req('p2', 'parent', 't2'), req('p3', 'parent')];
    const out = claimPermissions(perms, 'sub', [call('t1', 'awaiting-permission'), call('t2', 'completed')]);
    expect(out.map((p) => p.sessionId)).toEqual(['sub', 'parent', 'parent']);
  });
});
