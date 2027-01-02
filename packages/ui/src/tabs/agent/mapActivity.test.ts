import type { ChatItem, PermissionRequest, SessionSummary } from '@aieditor/shared';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AgentMap, useAgentView } from './AgentMap.tsx';
import {
  directBranches,
  excerpt,
  feedGroups,
  mapFamily,
  mapTitles,
  merged,
  phase,
  readers,
  summary,
  toolExcerpt,
  unread,
  visibleRequests,
  words,
} from './mapActivity.ts';
import { wirePath } from './mapMotion.ts';

const at = '2026-12-27T15:00:00.000Z';
const later = '2026-12-27T15:00:02.000Z';
const lead: SessionSummary = {
  id: 'lead',
  repoId: 'repo',
  title: 'Terrain',
  worktreePath: '/repo',
  depth: 0,
  state: 'running',
  backend: 'codex-acp',
  provider: 'codex',
  mode: 'accept-edits',
  origin: 'user',
  autoDelegate: false,
  createdAt: at,
  updatedAt: at,
};
const child: SessionSummary = {
  ...lead,
  id: 'weather',
  title: 'Weather',
  parentId: lead.id,
  origin: 'subagent',
  depth: 1,
};
const request: PermissionRequest = {
  id: 'req',
  sessionId: child.id,
  kind: 'network',
  source: 'acp',
  options: [],
  title: 'Download?',
  createdAt: later,
  detail: { url: 'https://example.test' },
  toolCallId: 'fetch',
};
const first: ChatItem = { kind: 'agent', id: 'same', at, text: 'First' };
const second: ChatItem = { kind: 'agent', id: 'next', at: later, text: 'Second' };
const tool: ChatItem = {
  id: 'it',
  kind: 'tool',
  at,
  toolCall: {
    id: 'fetch',
    sessionId: child.id,
    title: 'Read file',
    kind: 'fetch',
    status: 'awaiting-permission',
    startedAt: at,
  },
};
const snapshot = (...items: ChatItem[]) => ({ items, failed: false });

function Conversation() {
  const view = useAgentView(lead, [lead, child], []);
  const props = { view, items: [], extra: null, open: () => {}, children: 'Transcript' };
  return createElement(Fragment, null, view.controls, createElement(AgentMap, props));
}

function Family({
  items = [],
  sessions,
  perms,
  filter,
}: {
  items?: ChatItem[];
  sessions: SessionSummary[];
  perms: PermissionRequest[];
  filter: string;
}) {
  const view = useAgentView({ ...lead, model: 'opus', effort: 'high' }, sessions, perms);
  const props = {
    view: { ...view, visited: true, filter },
    items,
    extra: null,
    open: () => {},
    children: null,
  };
  return createElement(Fragment, null, view.controls, createElement(AgentMap, props));
}

describe('agent map', () => {
  it('shows each agent’s own settings, including workers, and keeps commands out of the graph', () => {
    const parent = { ...child, model: 'sonnet', effort: 'low', statusLine: 'Bash(npm test)' };
    const worker = { ...child, id: 'worker', parentId: child.id, model: 'haiku', effort: 'medium' };
    const unknown = { ...child, id: 'unknown', model: 'other' };
    const html = renderToStaticMarkup(
      createElement(Family, { sessions: [lead, parent, worker, unknown], perms: [], filter: '' }),
    );
    for (const [id, model, effort] of [
      ['lead', 'Opus', 'High effort'],
      ['weather', 'Sonnet', 'Low effort'],
      ['worker', 'Haiku', 'Medium effort'],
      ['unknown', 'Other', 'Effort unknown'],
    ]) {
      const card = html.split(`data-agent="${id}"`)[1]?.split('</button>')[0];
      expect(card).toContain(model);
      expect(card).toContain(effort);
    }
    expect(html).not.toContain('Bash(npm test)');
    expect(html.match(/class="am-art"/g)).toHaveLength(3);
  });

  it('keeps command details folded under the update and displays failures alongside running work', () => {
    const run = {
      ...tool,
      at: later,
      toolCall: {
        ...tool.toolCall,
        sessionId: lead.id,
        title: 'npm test',
        kind: 'execute' as const,
        status: 'running' as const,
      },
    };
    const failed = {
      ...run,
      id: 'failed',
      toolCall: { ...run.toolCall, id: 'failed', status: 'failed' as const },
    };
    const html = renderToStaticMarkup(
      createElement(Family, { sessions: [lead, child], perms: [], filter: '', items: [first, failed, run] }),
    );
    expect(html.match(/class="am-entry /g)).toHaveLength(1);
    const [closed, expanded] = html.split('</summary>');
    expect(closed).toContain('<details class="am-tool"><summary>');
    expect(closed).toContain('2 commands');
    expect(closed).toContain('· Failed');
    expect(closed).toContain('· Running');
    expect(closed).not.toContain('npm test');
    expect(expanded?.match(/npm test/g)).toHaveLength(2);
    expect(expanded?.match(/Open in Chat/g)).toHaveLength(2);
  });

  it('moves a repeated task prefix to the header only when shared by the branches', () => {
    const a = { ...child, title: 'Accounts: billing' };
    const b = { ...child, id: 'setup', title: 'Accounts: setup' };
    const titles = mapTitles(lead, [a, b]);
    expect(titles.heading).toBe('Accounts');
    expect(titles.name(a)).toBe('Billing');
    expect(titles.name(b)).toBe('Setup');
    expect(titles.name({ ...b, title: 'Other: setup' })).toBe('Other: setup');
    expect(mapTitles(lead, [a]).name(a)).toBe(a.title);
    expect(mapTitles(lead, [a, { ...b, title: 'API: setup' }]).heading).toBe(lead.title);
    expect(mapTitles(lead, [a, { ...b, title: 'Accounts: ' }]).name(a)).toBe(a.title);
  });

  it('groups consecutive calls with their own update, newest first, retaining transcript targets', () => {
    const command = { ...tool, toolCall: { ...tool.toolCall, kind: 'execute' as const } };
    const rows = feedGroups([
      { session: child, item: first },
      { session: child, item: command, status: 'Done' },
      { session: child, item: { ...command, id: 'two' }, status: 'Failed' },
      { session: lead, item: second },
      { session: child, item: { ...command, id: 'three' }, status: 'Running' },
    ]);
    expect(rows.map((r) => r.item.id)).toEqual(['three', second.id, first.id]);
    expect(rows[2]?.calls.map((c) => [c.id, c.status])).toEqual([
      ['it', 'Done'],
      ['two', 'Failed'],
    ]);
    expect(rows[0]?.calls.map((c) => c.id)).toEqual(['three']);
  });

  it('follows workers under their own branch, excluding other families and a third level', () => {
    const parent: SessionSummary = { ...child, origin: 'hub' };
    const worker = { ...child, id: 'alpha', parentId: parent.id, depth: 2 };
    const next = { ...worker, id: 'beta', title: 'Forecast', createdAt: later };
    const other = { ...child, id: 'other', createdAt: later };
    const outside = { ...worker, id: 'unrelated', parentId: 'foreign' };
    const deep = { ...worker, id: 'deep', parentId: worker.id, depth: 3 };
    const sessions = [next, other, lead, deep, parent, outside, worker];
    const perms = [worker, deep].map((s) => ({ ...request, id: s.id, sessionId: s.id }));
    const html = renderToStaticMarkup(createElement(Family, { sessions, perms, filter: next.id }));
    expect(html).toContain('1 needs you');
    expect(html).toContain('data-signal="alpha"');
    expect(html).toContain('data-agent="beta" data-parent="weather"');
    expect(html).toContain('Open Forecast transcript');
    expect(html).toContain('data-activity="Needs you"');
    expect(html).not.toContain('data-agent="deep"');
    expect(html).not.toContain('data-agent="unrelated"');
    expect(html).toContain('1 worker active');
  });

  it('keeps each fork in creation order and drops only the archived worker', () => {
    const worker: SessionSummary = {
      ...child,
      id: 'worker',
      parentId: child.id,
      depth: 2,
      archived: true,
      inactiveAt: at,
      state: 'done',
    };
    const next = { ...worker, id: 'next', createdAt: later, archived: false };
    const sibling = { ...child, id: 'sibling', createdAt: later };
    const sessions = [next, sibling, lead, child, worker];
    expect(mapFamily(sessions, lead.id).groups).toEqual([
      { parent: child, workers: [next] },
      { parent: sibling, workers: [] },
    ]);
    expect(
      mapFamily(
        sessions.filter((s) => s !== child),
        lead.id,
      ).branches,
    ).toEqual([sibling]);
  });

  it('draws a second fork from the card edge on wide maps and the bottom port when stacked', () => {
    const parent = { offsetLeft: 240, offsetTop: 100, offsetWidth: 300, offsetHeight: 100 };
    const worker = { offsetLeft: 620, offsetTop: 50, offsetWidth: 220, offsetHeight: 76 };
    expect(wirePath(parent, worker, false)).toBe('M540 150 C580 150 580 88 620 88');
    expect(wirePath(parent, { ...worker, offsetLeft: 282, offsetTop: 220 }, false)).toBe(
      'M260 200 V240 Q260 258 282 258',
    );
  });

  it('counts running workers when the lead is idle and no tool has reported a status yet', () => {
    const worker = { ...child, id: 'worker', title: 'Forecast', parentId: child.id };
    expect(summary([{ ...lead, state: 'idle' }, { ...child, state: 'done' }, worker], [])).toBe(
      'Forecast is working.',
    );
  });
  it('keeps the view switch and starts chat directly with the transcript when a sub-agent is running', () => {
    const html = renderToStaticMarkup(createElement(Conversation));
    expect(html).toContain('>Chat</button>');
    expect(html).toContain('>Agent map</button>');
    expect(html).toContain('class="am-thread col">Transcript</div>');
  });
  it.each(['subagent', 'hub'] as const)('drops a finished %s agent as soon as it is archived', (origin) => {
    const done: SessionSummary = { ...child, origin, state: 'done', inactiveAt: at };
    expect(directBranches([lead, done], lead.id)).toEqual([done]);
    expect(directBranches([lead, { ...done, archived: true }], lead.id)).toEqual([]);
  });
  it('keeps a focused historical session and waiting agents inside the reader budget', () => {
    const all = Array.from({ length: 28 }, (_, i) => ({ ...child, id: String(i) }));
    const ids = readers(all, '27', new Set(['20'])).map((s) => s.id);
    expect(ids).toHaveLength(8);
    expect(ids.slice(0, 2)).toEqual(['27', '20']);
  });
  it('limits requests to the visible family, oldest first, and reports the true owner', () => {
    const leadAsk = { ...request, id: 'other', createdAt: at, sessionId: lead.id };
    const agents = [lead, child];
    const list = visibleRequests(agents, [request, { ...request, sessionId: 'foreign' }, leadAsk]);
    expect(list).toEqual([leadAsk, request]);
    expect(summary(agents, list)).toBe('Lead agent needs network access.');
    expect(summary(agents, [request])).toBe('Weather needs network access.');
    expect(phase(child, true)).toBe('Needs you');
    expect(phase({ ...child, state: 'idle' }, false)).toBe('Idle');
    expect(phase({ ...child, state: 'error' }, false)).toBe('Failed');
  });
  it('merges by timestamp, filters by session, and drops removed readers immediately', () => {
    const data = new Map([
      [lead.id, snapshot(second)],
      [child.id, snapshot(first)],
    ]);
    expect(merged([lead, child], data, '', []).map((r) => r.item)).toEqual([first, second]);
    expect(merged([lead, child], data, child.id, []).map((r) => r.item)).toEqual([first]);
    expect(merged([lead], data, '', []).map((r) => r.item)).toEqual([second]);
  });
  it('shows tool progress in place without reviving stale work', () => {
    const run = { ...tool, toolCall: { ...tool.toolCall, status: 'running' as const } };
    const state = (s: SessionSummary, items: ChatItem[]) =>
      merged([s], new Map([[s.id, snapshot(...items)]]), '', [])[0]?.status;
    expect(state(child, [run])).toBe('Running');
    expect(state(child, [{ ...run, toolCall: { ...run.toolCall, status: 'completed' } }])).toBe('Done');
    expect(
      state({ ...child, recent: [{ id: run.id, title: 'Read file', mono: false, status: 'failed', at }] }, [
        run,
      ]),
    ).toBe('Failed');
    expect(state({ ...child, state: 'done' }, [run])).toBeUndefined();
    expect(
      state(child, [run, { kind: 'user', id: 'later', at: later, source: 'desktop', text: 'Next' }]),
    ).toBeUndefined();
  });
  it('ends a tool turn at delivery even when the prompt was queued before that tool started', () => {
    const prompt = { kind: 'user', id: 'queued', at, source: 'desktop', text: 'Next' } as const;
    const run = {
      ...tool,
      at: later,
      toolCall: { ...tool.toolCall, startedAt: later, status: 'running' as const },
    };
    const state = (item: ChatItem) => {
      const data = new Map([[child.id, snapshot(...excerpt([item, run]))]]);
      return merged([child], data, '', []).find((r) => r.item.id === run.id)?.status;
    };
    expect(state({ ...prompt, delivery: 'queued' })).toBe('Running');
    expect(state({ ...prompt, delivery: 'sent', sentAt: '2026-12-27T15:00:03.000Z' })).toBeUndefined();
  });

  it('hides just the matching tool until its decision resolves', () => {
    const data = new Map([
      [lead.id, snapshot(tool)],
      [child.id, snapshot(tool)],
    ]);
    expect(merged([lead, child], data, '', [request]).map((r) => r.session.id)).toEqual([lead.id]);
    expect(merged([lead, child], data, '', [])).toHaveLength(2);
  });
  it('shows a mirrored hub report once and keeps the recipient copy when filtered', () => {
    const report: ChatItem = {
      kind: 'hub',
      direction: 'report',
      id: 'report',
      untrusted: true,
      fromSessionId: child.id,
      toSessionId: lead.id,
      at,
      text: 'Done',
    };
    const data = new Map([
      [lead.id, snapshot({ ...report, id: 'other-transcript-id' })],
      [child.id, snapshot(report)],
    ]);
    expect(merged([lead, child], data, '', []).map((r) => r.session.id)).toEqual([child.id]);
    expect(merged([lead, child], data, lead.id, [])).toHaveLength(1);
  });
  it('does not count the first snapshot, a token or a reconnect backfill as a new message', () => {
    expect(unread([first], undefined)).toBe(0);
    expect(unread([{ ...first, text: 'First token' }], first)).toBe(0);
    expect(unread([first], second)).toBe(0);
    expect(unread([first, second], first)).toBe(1);
  });
  it('ignores late backfill after the read marker but counts a new item in the same millisecond', () => {
    const sameTime: ChatItem = { ...second, id: 'simultaneous', text: 'Also new' };
    expect(unread([second, first], second)).toBe(0);
    expect(unread([second, first, sameTime], second)).toBe(1);
  });
  it('links only the surviving reply after transcript repair, including across the excerpt boundary', () => {
    const echo: ChatItem = { ...first, id: 'echo', at: later };
    const tail = Array.from({ length: 59 }, (_, i) => ({ ...second, id: String(i), text: String(i) }));
    expect(excerpt([first, echo, ...tail]).map((i) => i.id)).toEqual([first.id, ...tail.map((i) => i.id)]);
  });
  it('links split browser status rows using their transcript IDs', () => {
    const status: ChatItem = { ...first, text: '::browser-complete{title="Inspected the chart"}' };
    expect(excerpt([status]).map((i) => i.id)).toEqual(['same:browser:0']);
  });
  it('keeps queued delivery visible, excluding discarded prompts and private thoughts', () => {
    const prompt: ChatItem = {
      kind: 'user',
      source: 'desktop',
      id: 'user',
      at,
      text: 'Next',
      delivery: 'queued',
    };
    expect(words(prompt)).toBe('Next · queued');
    expect(
      excerpt([prompt, { ...prompt, delivery: 'discarded' }, { kind: 'thought', id: 't', at, text: '...' }]),
    ).toEqual([prompt]);
    expect(
      excerpt(Array.from({ length: 200 }, (_, i) => ({ ...first, id: String(i), text: String(i) }))),
    ).toHaveLength(60);
  });
});

it('shows actual reverted file counts and caps a large patch and output', () => {
  const preview = toolExcerpt({
    id: 'a',
    kind: 'edit',
    sessionId: lead.id,
    title: 'Edit chart',
    status: 'completed',
    startedAt: at,
    changes: [
      {
        path: 'chart.ts',
        additions: 42,
        deletions: 6,
        reverted: true,
        revertible: false,
        patch: `+new line${'x'.repeat(10000)}`,
      },
    ],
    output: 'y'.repeat(12000),
  });
  expect(preview).toContain('chart.ts +42 −6 · reverted');
  expect(preview).toContain('+new line');
  expect(preview.length).toBeLessThanOrEqual(8000);
});
