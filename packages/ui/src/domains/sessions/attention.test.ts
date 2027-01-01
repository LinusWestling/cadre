import type { PermissionRequest, RecentRepo, SessionSummary } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import {
  attentionCounts,
  mergeOrder,
  orderByAttention,
  pruneVisits,
  type SessionVisits,
  sessionAttention,
} from './attention.ts';
import { filesChangedText, permissionLine } from './list.ts';

const at = (second: number) => new Date(second * 1000).toISOString();
const session = (id: string, patch: Partial<SessionSummary> = {}): SessionSummary => ({
  id,
  repoId: 'a',
  worktreePath: '/a',
  title: id,
  state: 'idle',
  provider: 'claude',
  backend: 'claude-native',
  mode: 'accept-edits',
  origin: 'user',
  depth: 0,
  autoDelegate: false,
  createdAt: at(1),
  updatedAt: at(1),
  ...patch,
});
const repo = (id: string, name: string): RecentRepo => ({ id, name, path: `/${id}`, lastOpenedAt: '' });
const visits = { baseline: 2000, opened: { seen: 9000 } };

const perm: PermissionRequest = {
  id: 'perm',
  sessionId: 'agent',
  kind: 'shell',
  source: 'acp',
  title: 'Run a command',
  detail: { command: 'npm prune' },
  options: [],
  createdAt: at(10),
};

describe('attention ordering', () => {
  it('uses the earliest need anywhere below a root and preserves sibling order', () => {
    const list = [
      session('perm-parent'),
      session('child', { parentId: 'perm-parent', createdAt: at(2) }),
      session('old-child', { parentId: 'perm-parent', createdAt: at(1) }),
      session('agent', { origin: 'subagent', parentId: 'child', state: 'waiting', updatedAt: at(18) }),
      session('login', { state: 'login-needed', loginNeededAt: at(11), updatedAt: at(30) }),
      session('failure', { state: 'error', inactiveAt: at(12) }),
      session('waiting', { state: 'waiting', waitingAt: at(9), updatedAt: at(24) }),
      session('ready-first', { state: 'done', inactiveAt: at(14) }),
      session('ready-second', { state: 'done', inactiveAt: at(13) }),
      session('working', { state: 'running', createdAt: at(5), updatedAt: at(30) }),
      session('paused', { state: 'paused', usagePause: { at: at(2), windowId: 'daily' }, createdAt: at(2) }),
      session('old', { inactiveAt: at(1) }),
      session('seen', { state: 'done', inactiveAt: at(8) }),
      session('archived', { state: 'error', archived: true }),
    ];
    const { groups } = orderByAttention(list, [repo('a', 'A')], [perm], visits);
    expect(groups[0]?.tree.roots.map((s) => s.id)).toEqual([
      'waiting',
      'perm-parent',
      'login',
      'failure',
      'ready-first',
      'ready-second',
      'paused',
      'working',
      'seen',
      'old',
    ]);
    expect(groups[0]?.tree.kids.get('perm-parent')?.map((s) => s.id)).toEqual(['old-child', 'child']);
    expect(groups[0]?.g).toMatchObject({ needs: 4, ready: 2, running: 2, total: 10 });
  });

  it('a child lends its parent a need or its work, never its own result', () => {
    const rankWith = (parent: Partial<SessionSummary>, child: Partial<SessionSummary>) =>
      orderByAttention(
        [session('p', parent), session('c', { parentId: 'p', ...child })],
        [repo('a', 'A')],
        [],
        visits,
      ).ranks.get('p')?.rank;
    const finished = { state: 'done', inactiveAt: at(20) } as const;
    expect(rankWith({ state: 'running' }, finished)).toBe(2);
    expect(rankWith({}, finished)).toBe(3);
    expect(rankWith({}, { state: 'error', inactiveAt: at(20) })).toBe(3);
    expect(rankWith(finished, { state: 'running' })).toBe(2);
    expect(rankWith(finished, { state: 'waiting' })).toBe(0);
  });

  it('a failure needs the user until the chat was opened', () => {
    const failed = session('seen', { state: 'error', inactiveAt: at(10) });
    expect(sessionAttention(failed, visits).rank).toBe(0);
    expect(sessionAttention(failed, { ...visits, opened: { seen: 11_000 } }).rank).toBe(3);
  });

  it('keeps repositories in name order whatever their sessions are doing', () => {
    const repos = [repo('z', 'zeta'), repo('b', 'Beta'), repo('c', 'core'), repo('a', 'alpha')];
    const order = (patch: Record<string, Partial<SessionSummary>>, opened: SessionVisits = visits) =>
      orderByAttention(
        repos.map((r) => session(`in-${r.id}`, { repoId: r.id, ...patch[r.id] })),
        repos,
        [],
        opened,
      ).groups.map(({ g }) => g.name);
    const byName = ['alpha', 'Beta', 'core', 'zeta'];
    const busy: Record<string, Partial<SessionSummary>> = {
      z: { state: 'waiting', waitingAt: at(2) },
      c: { state: 'error', inactiveAt: at(4) },
      b: { state: 'running' },
    };
    expect(order({})).toEqual(byName);
    expect(order(busy)).toEqual(byName);
    // Opening the failed chat lowers its rank. Its repository stays where it was.
    expect(order(busy, { ...visits, opened: { 'in-c': 9000 } })).toEqual(byName);
  });

  it('orders only parent sessions by importance and leaves sub-sessions in creation order', () => {
    const { groups } = orderByAttention(
      [
        session('quiet'),
        session('parent', { createdAt: at(2) }),
        session('first', { parentId: 'parent', createdAt: at(3) }),
        session('urgent', { parentId: 'parent', createdAt: at(4), state: 'waiting', waitingAt: at(5) }),
      ],
      [repo('a', 'A')],
      [],
      visits,
    );
    expect(groups[0]?.tree.roots.map((s) => s.id)).toEqual(['parent', 'quiet']);
    expect(groups[0]?.tree.kids.get('parent')?.map((s) => s.id)).toEqual(['first', 'urgent']);
  });

  it('requires a completion after the baseline or last visit and skips stopped and archived sessions', () => {
    expect(sessionAttention(session('new', { inactiveAt: at(3) }), visits).rank).toBe(1);
    expect(sessionAttention(session('old', { inactiveAt: at(2), updatedAt: at(20) }), visits).rank).toBe(3);
    expect(sessionAttention(session('seen', { inactiveAt: at(9) }), visits).rank).toBe(3);
    expect(sessionAttention(session('seen', { inactiveAt: at(10) }), visits).rank).toBe(1);
    expect(
      sessionAttention(session('stopped', { statusLine: 'stopped', inactiveAt: at(10) }), visits).rank,
    ).toBe(3);
    expect(sessionAttention(session('archived', { archived: true, inactiveAt: at(10) }), visits).rank).toBe(
      3,
    );
    expect(pruneVisits(visits, new Set(['seen']))).toBe(visits);
    expect(pruneVisits(visits, new Set())).toEqual({ baseline: 2000, opened: {} });
  });

  it('summarizes the attention counts, with working and total as fallbacks', () => {
    const counts = { needs: 2, ready: 1, running: 1, total: 5 };
    expect(attentionCounts(counts)).toBe('2 need you · 1 ready');
    expect(attentionCounts({ ...counts, needs: 1, ready: 0 })).toBe('1 needs you');
    expect(attentionCounts({ ...counts, needs: 0 })).toBe('1 ready');
    expect(attentionCounts({ ...counts, needs: 0, ready: 0 })).toBe('1 working');
    expect(attentionCounts({ ...counts, needs: 0, ready: 0, paused: 1 })).toBe('1 paused');
    expect(attentionCounts({ ...counts, needs: 0, ready: 0, running: 0 })).toBe('5 sessions');
  });

  it('describes changes, commands and questions in the row', () => {
    expect(filesChangedText(undefined)).toBe('No files changed');
    expect(filesChangedText(3)).toBe('3 files changed');
    expect(filesChangedText(1)).toBe('1 file changed');
    expect(permissionLine(perm, false)).toBe('Wants to run npm prune');
    expect(permissionLine({ ...perm, kind: 'network', detail: { url: 'https://a.se' } }, false)).toBe(
      'Wants to open https://a.se',
    );
    expect(permissionLine({ ...perm, kind: 'outside-repo', detail: { paths: ['../x.json'] } }, false)).toBe(
      'Wants to use ../x.json, outside the project',
    );
    expect(permissionLine(perm, true)).toBe('Waiting for your approval');
    expect(
      permissionLine(
        {
          ...perm,
          questions: [{ question: 'Where next?', header: 'Next', options: [], multiSelect: false }],
        },
        false,
      ),
    ).toBe('Asks: Where next?');
  });
});

describe('merging order under the pointer', () => {
  const merge = (previous: string[], next: string[]) => mergeOrder(previous, next, (id) => id);
  it('keeps surviving rows, drops removed rows and inserts new ones after their natural predecessors', () => {
    expect(merge(['a', 'gone', 'b', 'c'], ['first', 'c', 'new', 'next', 'a', 'b', 'last'])).toEqual([
      'first',
      'a',
      'b',
      'last',
      'c',
      'new',
      'next',
    ]);
  });
  it('keeps a row inserted during the same pointer lock when the natural order changes again', () => {
    const locked = merge(['a', 'b'], ['b', 'c', 'a']);
    expect(merge(locked, ['c', 'b', 'a'])).toEqual(['a', 'b', 'c']);
  });
});

it('keeps a repository with an active task visible without counting it as a chat', () => {
  const repos = [repo('a', 'App'), repo('b', 'Other')];
  for (const sessions of [[], [session('old', { archived: true })]]) {
    const { groups } = orderByAttention(sessions, repos, [], visits, new Set(['a']));
    expect(groups).toMatchObject([{ g: { repoId: 'a', name: 'App', total: 0 }, tree: { roots: [] } }]);
    expect(orderByAttention(sessions, repos, [], visits).groups).toEqual([]);
  }
});

it('keeps a finished turn with background work in the active group', () => {
  const s = session('d', { state: 'done', inactiveAt: at(4) });
  expect(sessionAttention({ ...s, background: 1 }, visits).rank).toBe(2);
  expect(sessionAttention(s, visits).rank).toBe(1);
});
