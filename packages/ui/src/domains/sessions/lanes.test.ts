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
  boardOpen,
  capLanes,
  claimPermissions,
  isSubagent,
  type LaneSession,
  laneAxis,
  laneBoard,
  laneSessions,
  laneSpan,
  laneSteps,
  lanesTitle,
  laneTicks,
  laneTime,
  laneTone,
  linkAgentCalls,
  ownSubagents,
  sidebarAnchor,
  sidebarSessions,
  subsTarget,
  unfinishedFirst,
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

  it('leaves out a sub-agent whose parent is gone too', () => {
    const orphan = session('orphan', { origin: 'subagent', parentId: 'gone' });
    const rootless = session('rootless', { origin: 'subagent' });
    expect(sidebarSessions([orphan, rootless])).toEqual([]);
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

describe('laneBoard', () => {
  const none = new Set<string>();
  const sub = (id: string, min: number, over: Partial<SessionSummary> = {}) =>
    lane(session(id, { origin: 'subagent', createdAt: at(min), ...over }));
  const on = (b: ReturnType<typeof laneBoard>) => b?.lanes.map((l) => l.s.id);

  it('is not there without agents, and is there when the transcript is empty', () => {
    expect(laneBoard([user('u1', 0)], [], none)).toBeUndefined();
    expect(laneBoard([], [sub('a', 1)], none)).toMatchObject({ id: 'lanes:a', turnAt: at(1) });
  });

  it('shows the agents of the newest turn that started any', () => {
    const items = [user('u1', 0), agent('a1', 1), user('u2', 10), agent('a2', 12), user('u3', 20)];
    const b = laneBoard(
      items,
      [sub('old', 2, { state: 'done' }), sub('x', 11, { state: 'done' }), sub('y', 12, { state: 'done' })],
      none,
    );
    expect(on(b)).toEqual(['x', 'y']);
    expect(b).toMatchObject({ id: 'lanes:x', turnAt: at(10) });
  });

  it('never leaves out an agent of an earlier turn that still has work', () => {
    const items = [user('u1', 0), user('u2', 10)];
    const lanes = [
      sub('done', 1, { state: 'done' }),
      sub('runs', 2, { state: 'running' }),
      sub('paused', 3, { state: 'paused' }),
      sub('asks', 4, { state: 'done' }),
      sub('new', 11, { state: 'done' }),
    ];
    const b = laneBoard(items, lanes, new Set(['asks']));
    expect(on(b)).toEqual(['runs', 'paused', 'asks', 'new']);
    expect(b).toMatchObject({ id: 'lanes:new', turnAt: at(0) });
  });

  it('lets a stopped or failed agent of an earlier turn go, like a finished one', () => {
    const items = [user('u1', 0), user('u2', 10)];
    const lanes = [
      sub('stopped', 1, { state: 'stopped' }),
      sub('failed', 2, { state: 'error' }),
      sub('new', 11, { state: 'running' }),
    ];
    expect(on(laneBoard(items, lanes, none))).toEqual(['new']);
  });

  it('keeps a nested sub-agent with the one that started it', () => {
    const items = [user('u1', 0), user('u2', 10)];
    const deep = lane(session('deep', { origin: 'subagent', createdAt: at(11), state: 'done' }), 1);
    const b = laneBoard(items, [sub('a', 1, { state: 'done' }), deep], none);
    expect(on(b)).toEqual(['a', 'deep']);
    expect(b?.turnAt).toBe(at(0));
  });

  it('counts a queued message from its delivery, and a task-notification as a turn', () => {
    const queued = user('q', 2, { delivery: 'sent', sentAt: at(10) });
    expect(laneBoard([user('u1', 0), queued], [sub('a', 5)], none)?.turnAt).toBe(at(0));
    expect(laneBoard([user('u1', 0), queued], [sub('a', 12)], none)?.turnAt).toBe(at(10));
    const items = [user('u1', 0), note('s1', 5, 'task-notification')];
    expect(laneBoard(items, [sub('a', 7)], none)?.turnAt).toBe(at(5));
  });
});

describe('laneBoard: inactive agents', () => {
  const none = new Set<string>();
  const items = [user('u1', 0)];
  const put = (id: string, stopped: number, over: Partial<SessionSummary> = {}, depth = 0) =>
    lane(
      session(id, {
        origin: 'hub',
        createdAt: at(1),
        state: 'done',
        archived: true,
        inactiveAt: at(stopped * 60),
        ...over,
      }),
      depth,
    );
  const on = (lanes: LaneSession[], min: number) =>
    laneBoard(items, lanes, none, undefined, Date.parse(at(min * 60)))?.lanes.map((l) => l.s.id);

  it('lets an archived agent of the newest turn go 15 minutes after it last worked', () => {
    const lanes = [put('runs', 0, { state: 'running', archived: false }), put('a', 5), put('b', 10)];
    expect(on(lanes, 19)).toEqual(['runs', 'a', 'b']);
    expect(on(lanes, 20)).toEqual(['runs', 'b']);
    expect(on(lanes, 25)).toEqual(['runs']);
  });

  it('keeps one its parent did not archive, and is gone with the last agent', () => {
    expect(on([put('kept', 5, { archived: false })], 59)).toEqual(['kept']);
    expect(on([put('a', 5), put('b', 10)], 25)).toBeUndefined();
  });

  it('shows one the user came back from again, for 15 minutes', () => {
    const seen = (min: number) =>
      laneBoard(
        items,
        [put('a', 5)],
        none,
        { lane: 'a', n: Date.parse(at(30 * 60)) },
        Date.parse(at(min * 60)),
      );
    expect(seen(44)?.lanes.map((l) => l.s.id)).toEqual(['a']);
    expect(seen(45)).toBeUndefined();
  });

  it('keeps an agent as long as one below it', () => {
    const lanes = [put('a', 2), put('below', 10, { parentId: 'a' }, 1)];
    expect(on(lanes, 20)).toEqual(['a', 'below']);
    expect(on(lanes, 25)).toBeUndefined();
  });
});

describe('laneBoard: messages and Back', () => {
  const none = new Set<string>();
  const done = (id: string, min: number) =>
    lane(session(id, { origin: 'subagent', createdAt: at(min), state: 'done' }));

  it('does not begin a turn at a message the agent never received', () => {
    for (const delivery of ['queued', 'not-sent', 'unconfirmed', 'discarded'] as const) {
      const b = laneBoard([user('u1', 0), user('u2', 5, { delivery })], [done('a', 1), done('b', 6)], none);
      expect(b?.lanes.map((x) => x.s.id)).toEqual(['a', 'b']);
    }
  });

  it('keeps an older agent the user came back from, until a newer turn starts agents', () => {
    const items = [user('u1', 0), user('u2', 10), user('u3', 20)];
    const on = (lanes: LaneSession[], n: number) =>
      laneBoard(items, lanes, none, { lane: 'a', n: Date.parse(at(n)) })?.lanes.map((x) => x.s.id);
    expect(on([done('a', 1), done('b', 2), done('c', 11)], 15)).toEqual(['a', 'c']);
    expect(on([done('a', 1), done('c', 11), done('d', 21)], 15)).toEqual(['d']);
  });
});

describe('linkAgentCalls', () => {
  const child = (items: ChatItem[]) =>
    items.map((it) => (it.kind === 'tool' ? it.toolCall.childSessionId : undefined));

  it('finds the sub-agent a call started by its title, one for one', () => {
    const items = [
      tool('t1', 1, 'agent', 'completed', { title: 'Agent(Explore)' }),
      tool('t2', 5, 'agent', 'running', { title: 'Agent(Explore new API)' }),
      tool('t3', 6, 'agent', 'running', { title: 'Agent(Explore)' }),
      tool('t4', 7, 'other', 'completed', { title: 'Explore' }),
    ];
    const out = linkAgentCalls(items, [lane(session('sub', { origin: 'subagent', title: 'Explore' }))]);
    expect(child(out)).toEqual(['sub', undefined, undefined, undefined]);
    expect(out[1]).toBe(items[1]);
  });

  it('also links a call that an ACP agent does not call an agent', () => {
    const items = [
      tool('t1', 1, 'other', 'completed', { title: 'Task: Explore chart libraries' }),
      tool('t2', 2, 'read', 'completed', { title: 'Explore chart libraries' }),
    ];
    const sub = lane(session('sub', { origin: 'subagent', title: 'Explore chart libraries' }));
    expect(child(linkAgentCalls(items, [sub]))).toEqual(['sub', undefined]);
  });

  it('links only a sub-agent this agent started, not a hub session or a nested one with the same title', () => {
    const items = [tool('t1', 1, 'agent', 'completed', { title: 'Review' })];
    const hub = lane(session('hub', { origin: 'hub', title: 'Review' }));
    const nested = lane(session('deep', { origin: 'subagent', title: 'Review' }), 1);
    const own = lane(session('own', { origin: 'subagent', title: 'Review' }));
    expect(child(linkAgentCalls(items, [hub, nested]))).toEqual([undefined]);
    expect(child(linkAgentCalls(items, [hub, nested, own]))).toEqual(['own']);
  });

  it('links a long title that was cut at another letter', () => {
    const long = 'x'.repeat(121);
    const items = [tool('t1', 1, 'agent', 'completed', { title: `${long.slice(0, 119)}…` })];
    const own = lane(session('own', { origin: 'subagent', title: long.slice(0, 120) }));
    expect(child(linkAgentCalls(items, [own]))).toEqual(['own']);
  });

  it('keeps a child id the agent reported, and gives that sub-agent to no other call', () => {
    const items = [
      tool('t1', 1, 'agent', 'completed', { title: 'Explore' }),
      tool('t2', 2, 'agent', 'completed', { title: 'Explore', childSessionId: 'sub' }),
      tool('t3', 3, 'agent', 'failed', { title: 'Docs' }),
    ];
    const lanes = [
      lane(session('sub', { origin: 'subagent', title: 'Explore' })),
      lane(session('docs', { origin: 'subagent', title: 'Docs' })),
    ];
    expect(child(linkAgentCalls(items, lanes))).toEqual([undefined, 'sub', undefined]);
    expect(linkAgentCalls(items, [])).toBe(items);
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
    expect(laneTone(session('c', { state: 'login-needed' }), false)).toBe('need');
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

  it('keeps login-needed agents open and does not call them working or finished', () => {
    expect(lanesTitle([l('a', 'login-needed')], new Set())).toBe('1 sub-agent · 1 needs you');
    expect(lanesTitle([l('a', 'login-needed'), l('b', 'done')], new Set())).toBe(
      '1 of 2 sub-agents finished · 1 needs you',
    );
    expect(boardOpen(undefined, [l('a', 'login-needed')], new Set())).toBe(true);
  });

  it('says when they are finished', () => {
    expect(lanesTitle([l('a', 'done'), l('b', 'done')], new Set())).toBe('2 sub-agents finished');
  });
});

describe('boardOpen', () => {
  const none = new Set<string>();

  it('is open while an agent works and folds when all are done', () => {
    expect(boardOpen(undefined, [l('a', 'running'), l('b', 'done')], none)).toBe(true);
    expect(boardOpen(undefined, [l('a', 'done'), l('b', 'done')], none)).toBe(false);
  });

  it('is open for one that waits for the user, unless the request needs the room', () => {
    expect(boardOpen(undefined, [l('a', 'done')], new Set(['a']))).toBe(true);
    expect(boardOpen(undefined, [l('a', 'done')], new Set(['b']))).toBe(false);
    expect(boardOpen(undefined, [l('a', 'running')], new Set(['a']), true)).toBe(false);
  });

  it('does what the user chose', () => {
    expect(boardOpen(false, [l('a', 'running')], none)).toBe(false);
    expect(boardOpen(true, [l('a', 'done')], none, true)).toBe(true);
  });
});

describe('unfinishedFirst', () => {
  it('puts agents with work left above the finished ones', () => {
    const lanes = [l('a', 'done'), l('b', 'running'), l('c', 'done'), l('d', 'paused')];
    expect(unfinishedFirst(lanes, new Set(['c'])).map((x) => x.s.id)).toEqual(['b', 'c', 'd', 'a']);
  });
});

describe('capLanes', () => {
  it('keeps every live lane, even above the cap', () => {
    const lanes = [l('a', 'running'), l('b', 'running'), l('c', 'running')];
    expect(capLanes(lanes, 2, new Set()).map((x) => x.s.id)).toEqual(['a', 'b', 'c']);
  });

  it('keeps the order', () => {
    const lanes = [l('a', 'done'), l('b', 'running'), l('c', 'done'), l('d', 'running')];
    expect(capLanes(lanes, 3, new Set()).map((x) => x.s.id)).toEqual(['a', 'b', 'd']);
  });

  it('keeps paused and waiting ones before any finished one', () => {
    const lanes = [l('p', 'paused'), l('a', 'done'), l('b', 'done'), l('c', 'done'), l('q', 'paused')];
    expect(capLanes(lanes, 4, new Set()).map((x) => x.s.id)).toEqual(['p', 'a', 'b', 'q']);
    expect(capLanes(lanes, 3, new Set(['c'])).map((x) => x.s.id)).toEqual(['p', 'c', 'q']);
  });

  it('hands back a copy when there is nothing to cut', () => {
    const lanes = [l('a', 'done')];
    expect(capLanes(lanes, 5, new Set())).toEqual(lanes);
    expect(capLanes(lanes, 5, new Set())).not.toBe(lanes);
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
