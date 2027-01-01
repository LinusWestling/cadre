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
  canArchive,
  claimPermissions,
  handedOff,
  hostSession,
  isSubagent,
  linkAgentCalls,
  ownSubagents,
  sidebarAnchor,
  sidebarSessions,
  subsTarget,
} from './subagents.ts';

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
const child = (s: SessionSummary, depth = 0) => ({ s, depth });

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
    expect(subsTarget(list, 'p')?.id).toBe('busy');
    expect(subsTarget([sub('old', 'done'), sub('new', 'done')], 'p')?.id).toBe('new');
    expect(subsTarget([{ ...sub('old', 'done'), archived: true }], 'p')).toBeUndefined();
    expect(subsTarget(list, undefined)).toBeUndefined();
  });
  it('opens the transcript of a sub-agent and a sub-session itself', () => {
    expect(subsTarget([sub('s', 'running')], 'p')?.opens).toBe('transcript');
    expect(subsTarget([session('h', { parentId: 'p', origin: 'hub' })], 'p')?.opens).toBe('session');
  });
});

describe('canArchive', () => {
  it('offers it for a sub-agent only once it is finished', () => {
    expect(canArchive(session('a', { origin: 'subagent', state: 'running' }))).toBe(false);
    expect(canArchive(session('a', { origin: 'subagent', state: 'done' }))).toBe(true);
    expect(canArchive(session('h', { origin: 'hub', state: 'running' }))).toBe(true);
  });
});

describe('sidebarSessions', () => {
  it('lists main sessions, sub-sessions and sub-agents at any depth', () => {
    const parent = session('parent');
    const sub = session('sub', { origin: 'subagent', parentId: 'parent' });
    const hub = session('hub', { origin: 'hub', parentId: 'parent' });
    const nested = session('nested', { origin: 'subagent', parentId: 'sub' });
    const inHub = session('inHub', { origin: 'subagent', parentId: 'hub' });
    const all = [parent, sub, hub, nested, inHub, session('top')];
    expect(sidebarSessions(all)).toEqual(all);
  });

  it('leaves out an archived sub-agent, what it started, and one below an archived session', () => {
    const parent = session('parent');
    const old = session('old', { origin: 'subagent', parentId: 'parent', archived: true });
    const below = session('below', { origin: 'subagent', parentId: 'old' });
    const away = session('away', { archived: true });
    const inAway = session('inAway', { origin: 'subagent', parentId: 'away' });
    expect(sidebarSessions([parent, old, below, away, inAway]).map((s) => s.id)).toEqual(['parent', 'away']);
  });

  it('leaves out a sub-agent whose parent is gone', () => {
    const orphan = session('orphan', { origin: 'subagent', parentId: 'gone' });
    const rootless = session('rootless', { origin: 'subagent' });
    expect(sidebarSessions([orphan, rootless])).toEqual([]);
  });
});

describe('sidebarAnchor', () => {
  const family = (archived?: boolean) =>
    new Map(
      [
        session('top'),
        session('mid', { origin: 'subagent', parentId: 'top' }),
        session('leaf', { origin: 'subagent', parentId: 'mid', ...(archived ? { archived } : {}) }),
      ].map((s) => [s.id, s]),
    );
  it('is the sub-agent itself, or the nearest row above an archived one', () => {
    expect(sidebarAnchor('leaf', family())).toBe('leaf');
    expect(sidebarAnchor('leaf', family(true))).toBe('mid');
    expect(sidebarAnchor('top', family())).toBe('top');
  });

  it('hostSession is the session whose CLI runs it', () => {
    expect(hostSession('leaf', family())).toBe('top');
    expect(hostSession('top', family())).toBe('top');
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

  it("keeps a sub-agent's request on its own row, and moves it up when that row is gone", () => {
    const parent = session('parent');
    const sub = session('sub', { origin: 'subagent', parentId: 'parent' });
    const byId = new Map([
      [parent.id, parent],
      [sub.id, sub],
    ]);
    const p = perm('p1', 'sub');
    expect(anchorPermissions([p], byId)[0]).toBe(p);
    const out = anchorPermissions([p], new Map(byId).set('sub', { ...sub, archived: true }))[0];
    expect(out?.id).toBe('p1');
    expect(out?.sessionId).toBe('parent');
  });
});

describe('handedOff', () => {
  it('lists the sub-agents under a session with their depth', () => {
    const top = session('top');
    const a = session('a', { origin: 'subagent', parentId: 'top', createdAt: at(2) });
    const b = session('b', { origin: 'subagent', parentId: 'top', createdAt: at(1) });
    const deep = session('deep', { origin: 'subagent', parentId: 'a', createdAt: at(3) });
    expect(handedOff([top, a, b, deep], 'top').map((l) => [l.s.id, l.depth])).toEqual([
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
    expect(handedOff([top, archived, hub, inHub, own], 'top').map((l) => [l.s.id, l.depth])).toEqual([
      ['archived', 0],
      ['hub', 0],
      ['inHub', 1],
    ]);
  });

  it('does not loop on a cycle', () => {
    const a = session('a', { origin: 'subagent', parentId: 'b' });
    const b = session('b', { origin: 'subagent', parentId: 'a' });
    expect(handedOff([a, b], 'a').map((l) => l.s.id)).toEqual(['b']);
  });
});

describe('ownSubagents', () => {
  it("leaves out what a hub session among them started: its requests belong to that session's chat", () => {
    const all = [
      session('p'),
      session('a', { parentId: 'p', origin: 'subagent' }),
      session('b', { parentId: 'a', origin: 'subagent' }),
      session('h', { parentId: 'p', origin: 'hub' }),
      session('s', { parentId: 'h', origin: 'subagent' }),
    ];
    const ids = (id: string) => ownSubagents(handedOff(all, id), id).map((s) => s.id);
    expect(handedOff(all, 'p').map((l) => l.s.id)).toContain('s');
    expect(ids('p')).toEqual(['a', 'b']);
    expect(ids('h')).toEqual(['s']);
  });
});

describe('linkAgentCalls', () => {
  const opens = (items: ChatItem[]) =>
    items.map((it) => (it.kind === 'tool' ? it.toolCall.childSessionId : undefined));

  it('finds the sub-agent a call started by its title, one for one', () => {
    const items = [
      tool('t1', 1, 'agent', 'completed', { title: 'Agent(Explore)' }),
      tool('t2', 5, 'agent', 'running', { title: 'Agent(Explore new API)' }),
      tool('t3', 6, 'agent', 'running', { title: 'Agent(Explore)' }),
      tool('t4', 7, 'other', 'completed', { title: 'Explore' }),
    ];
    const out = linkAgentCalls(items, [child(session('sub', { origin: 'subagent', title: 'Explore' }))]);
    expect(opens(out)).toEqual(['sub', undefined, undefined, undefined]);
    expect(out[1]).toBe(items[1]);
  });

  it('also links a call that an ACP agent does not call an agent', () => {
    const items = [
      tool('t1', 1, 'other', 'completed', { title: 'Task: Explore chart libraries' }),
      tool('t2', 2, 'read', 'completed', { title: 'Explore chart libraries' }),
    ];
    const sub = child(session('sub', { origin: 'subagent', title: 'Explore chart libraries' }));
    expect(opens(linkAgentCalls(items, [sub]))).toEqual(['sub', undefined]);
  });

  it('links only a sub-agent this agent started, not a hub session or a nested one with the same title', () => {
    const items = [tool('t1', 1, 'agent', 'completed', { title: 'Review' })];
    const hub = child(session('hub', { origin: 'hub', title: 'Review' }));
    const nested = child(session('deep', { origin: 'subagent', title: 'Review' }), 1);
    const own = child(session('own', { origin: 'subagent', title: 'Review' }));
    expect(opens(linkAgentCalls(items, [hub, nested]))).toEqual([undefined]);
    expect(opens(linkAgentCalls(items, [hub, nested, own]))).toEqual(['own']);
  });

  it('links a long title that was cut at another letter', () => {
    const long = 'x'.repeat(121);
    const items = [tool('t1', 1, 'agent', 'completed', { title: `${long.slice(0, 119)}…` })];
    const own = child(session('own', { origin: 'subagent', title: long.slice(0, 120) }));
    expect(opens(linkAgentCalls(items, [own]))).toEqual(['own']);
  });

  it('keeps a child id the agent reported, and gives that sub-agent to no other call', () => {
    const items = [
      tool('t1', 1, 'agent', 'completed', { title: 'Explore' }),
      tool('t2', 2, 'agent', 'completed', { title: 'Explore', childSessionId: 'sub' }),
      tool('t3', 3, 'agent', 'failed', { title: 'Docs' }),
    ];
    const lanes = [
      child(session('sub', { origin: 'subagent', title: 'Explore' })),
      child(session('docs', { origin: 'subagent', title: 'Docs' })),
    ];
    expect(opens(linkAgentCalls(items, lanes))).toEqual([undefined, 'sub', undefined]);
    expect(linkAgentCalls(items, [])).toBe(items);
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
