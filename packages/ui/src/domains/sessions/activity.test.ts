import type { ChatItem, ToolKind } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { activityLabel, activityRows, category } from './activity.ts';
import { mentionedChatFiles } from './chatFiles.ts';
import { groupTimeline } from './timeline.ts';

const at = '2026-01-01T10:00:00Z';
const hub = (
  id: string,
  direction: 'message' | 'task' | 'report',
  fromSessionId: string,
  toSessionId: string,
): ChatItem => ({ kind: 'hub', at, id, direction, fromSessionId, toSessionId, text: id, untrusted: true });
const tool = (id: string, kind: ToolKind, childSessionId?: string): ChatItem => ({
  kind: 'tool',
  id,
  at,
  toolCall: {
    id,
    sessionId: 'a',
    kind,
    title: id,
    startedAt: at,
    status: id === 'bad' ? 'failed' : 'completed',
    ...(childSessionId ? { childSessionId } : {}),
  },
});
it('preserves both directions, linked subagents and all tool kinds in a single activity', () => {
  const kinds: ToolKind[] = [
    'hub',
    'execute',
    'other',
    'delete',
    'read',
    'edit',
    'move',
    'fetch',
    'think',
    'search',
  ];
  const items = [
    hub('1', 'task', 'a', 'b'),
    hub('2', 'message', 'b', 'a'),
    tool('spawn', 'agent', 'b'),
    hub('3', 'message', 'a', 'b'),
    hub('4', 'report', 'b', 'a'),
    hub('5', 'message', 'c', 'a'),
    ...kinds.map((k, i) => tool(i === 1 ? 'bad' : k, k)),
  ];
  const [turn] = groupTimeline(items);
  if (turn?.t !== 'turn' || turn.parts[0]?.t !== 'fold') throw Error('missing fold');
  expect(turn.parts).toHaveLength(1);
  expect(turn.parts[0].items).toEqual(items);
  const rows = activityRows(turn.parts[0].items, 'a');
  expect(rows.map((r) => r.peer)).toEqual(['b', 'c', undefined]);
  expect(rows[0]?.items.map((i) => i.id)).toEqual(['1', '2', 'spawn', '3', '4']);
  expect(rows.map((r) => category(r))).toEqual(['Completed', 'Conversations', 'Needs review']);
  expect(activityLabel(rows)).toBe('2 agents · ' + (kinds.length + 1) + ' tool calls');
  expect(rows[2]?.failed).toBe(1);
});
it('keeps a single hub event collapsed on either side while leaving warnings and the final reply visible', () => {
  const msg = hub('1', 'report', 'b', 'a');
  expect(activityRows([msg], 'b')[0]?.peer).toBe('a');
  const [turn] = groupTimeline([
    msg,
    { kind: 'system', level: 'warn', at, id: '2', text: 'failed' },
    tool('shell', 'execute'),
    { kind: 'agent', at, id: '3', text: 'result' },
  ]);
  expect(turn?.t === 'turn' && turn.parts.map((p) => p.t)).toEqual(['fold', 'item', 'fold', 'item']);
});

it('keeps file links in earlier notes visible alongside the final answer on a phone', () => {
  const [turn] = groupTimeline(
    [
      { kind: 'agent', at, id: '1', text: 'Working' },
      { kind: 'agent', at, id: '2', text: 'PDF: ./marketing/phone/Storefronts.pdf.' },
      tool('later', 'execute'),
      { kind: 'agent', at, id: '3', text: '[Profiles](file:///tmp/Profiles.html)' },
    ],
    false,
    (text) => mentionedChatFiles(text).length > 0,
  );
  expect(turn?.t === 'turn' && turn.parts.map((p) => (p.t === 'item' ? p.item.id : p.t))).toEqual([
    'fold',
    '2',
    'fold',
    '3',
  ]);
});
