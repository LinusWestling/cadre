import {
  type ChatItem,
  modelLabel,
  type SessionSummary,
  type ToolCall,
  type ToolKind,
  type ToolStatus,
} from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Markdown, safeHref } from '../../../domains/sessions/components/Markdown.tsx';
import { withLanes } from '../../../domains/sessions/lanes.ts';
import {
  elapsed,
  foldSummary,
  groupTimeline,
  makeRel,
  orderItems,
  repairItems,
} from '../../../domains/sessions/timeline.ts';
import { sameTitleTags } from '../SessionTree.tsx';
import { editState } from '../ToolCard.tsx';

let n = 0;
const at = '2026-12-09T10:00:00.000Z';
const user = (text: string): ChatItem => ({ kind: 'user', id: `u${n++}`, at, text, source: 'desktop' });
const agent = (text: string, streaming = false): ChatItem => ({
  kind: 'agent',
  id: `a${n++}`,
  at,
  text,
  streaming,
});
const tool = (kind: ToolKind, status: ToolStatus = 'completed'): ChatItem => {
  const id = `t${n++}`;
  const toolCall: ToolCall = { id, sessionId: 's', kind, title: kind, status, startedAt: at };
  return { kind: 'tool', id, at, toolCall };
};

describe('preview links in markdown', () => {
  it('renders a preview: link as an anchor (marked keeps the scheme)', () => {
    const out = renderToStaticMarkup(
      createElement(Markdown, { text: '[Open it](preview:docs/ui-rework/wireframe.html)' }),
    );
    expect(out).toContain('href="preview:docs/ui-rework/wireframe.html"');
    expect(out).toContain('Open it');
  });
});

describe('groupTimeline', () => {
  it('keeps the reply before an injected task-notification turn visible', () => {
    const reply = agent('[Open the wireframe](preview:docs/w.html)');
    const note: ChatItem = {
      kind: 'system',
      id: 'sys1',
      at,
      level: 'info',
      text: 'A background task finished',
      code: 'task-notification',
    };
    const items = [user('go'), tool('read'), reply, note, tool('execute'), tool('read'), agent('done')];
    const turns = groupTimeline(items).filter((b) => b.t === 'turn');
    expect(turns).toHaveLength(2);
    const first = turns[0];
    if (first?.t !== 'turn') throw new Error('turn');
    expect(first.parts.some((p) => p.t === 'item' && p.item === reply)).toBe(true);
    // without the boundary the reply would have been folded as an in-between note
    const merged = groupTimeline([
      user('go'),
      tool('read'),
      reply,
      tool('execute'),
      tool('read'),
      agent('done'),
    ]);
    const mt = merged[1];
    if (mt?.t !== 'turn') throw new Error('turn');
    expect(mt.parts.some((p) => p.t === 'item' && p.item === reply)).toBe(false);
  });

  it('splits user bubbles and agent turns', () => {
    const b = groupTimeline([user('hi'), agent('hello'), user('more'), agent('ok')]);
    expect(b.map((x) => x.t)).toEqual(['user', 'turn', 'user', 'turn']);
  });

  it('folds finished tool calls and in-between notes of a finished turn, keeps the answer', () => {
    const items = [
      user('go'),
      agent('Let me look.'),
      tool('read'),
      tool('read'),
      agent('Now run it.'),
      tool('execute'),
      tool('edit'),
      agent('Done: **fixed**.'),
    ];
    const [, turn] = groupTimeline(items);
    if (turn?.t !== 'turn') throw new Error('no turn');
    expect(turn.parts.map((p) => p.t)).toEqual(['fold', 'item']);
    const fold = turn.parts[0];
    if (fold?.t !== 'fold') throw new Error('no fold');
    expect(fold.calls).toHaveLength(4);
    expect(fold.items).toHaveLength(6);
    expect(foldSummary(fold.calls).text).toBe('4 tool calls (2 read, 1 shell, 1 edit)');
  });

  it('keeps running and needs-you calls expanded; in a live turn the agent text stays visible', () => {
    const items = [
      user('go'),
      agent('Looking.'),
      tool('read'),
      tool('search'),
      tool('execute', 'running'),
      tool('edit', 'awaiting-permission'),
    ];
    const [, turn] = groupTimeline(items, true);
    if (turn?.t !== 'turn') throw new Error('no turn');
    expect(turn.parts.map((p) => (p.t === 'fold' ? 'fold' : p.item.kind))).toEqual([
      'agent',
      'fold',
      'tool',
      'tool',
    ]);
  });

  it('leaves a lone finished call as its own card', () => {
    const [, turn] = groupTimeline([user('x'), tool('edit'), agent('done')]);
    if (turn?.t !== 'turn') throw new Error('no turn');
    expect(turn.parts.map((p) => p.t)).toEqual(['item', 'item']);
  });

  it('counts failures in the summary', () => {
    const s = foldSummary([
      (tool('read', 'failed') as Extract<ChatItem, { kind: 'tool' }>).toolCall,
      (tool('read') as Extract<ChatItem, { kind: 'tool' }>).toolCall,
    ]);
    expect(s).toEqual({ text: '2 tool calls (2 read)', failed: 1, stopped: 0 });
  });
});

describe('makeRel', () => {
  const rel = makeRel(['/Users/me/code/repo', '/Users/me/code/repo.wt/feat']);
  it('strips the checkout and repo root', () => {
    expect(rel('/Users/me/code/repo.wt/feat/src/a.ts')).toBe('src/a.ts');
    expect(rel('Read /Users/me/code/repo/README.md')).toBe('Read README.md');
    expect(rel('cd /Users/me/code/repo && ls')).toBe('cd . && ls');
  });
  it('shortens other home paths to ~', () => {
    expect(rel('cat /Users/me/.zshrc')).toBe('cat ~/.zshrc');
    expect(rel('/home/kim/x')).toBe('~/x');
  });
});

describe('Markdown', () => {
  const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));
  it('renders GFM', () => {
    const out = html(
      '## Title\n\n**Markdown files:** `a.md`\n\n- one\n- [x] two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst x = 1;\n```',
    );
    expect(out).toContain('<h2>Title</h2>');
    expect(out).toContain('<strong>Markdown files:</strong>');
    expect(out).toContain('<code>a.md</code>');
    expect(out).toContain('<ul>');
    expect(out).toContain('<table>');
    expect(out).toContain('const x = 1;');
    expect(out).toContain('Copy');
  });
  it('never renders raw HTML or unsafe links', () => {
    const out = html('<script>alert(1)</script>\n\nhi <img src=x onerror=alert(1)> [x](javascript:alert(1))');
    expect(out).not.toContain('<script');
    expect(out).not.toContain('<img');
    expect(out).toContain('&lt;script&gt;');
    expect(out).not.toContain('javascript:');
    expect(safeHref('https://example.com')).toBe('https://example.com');
    expect(safeHref('file:///etc/passwd')).toBeNull();
  });
});

describe('elapsed', () => {
  it('formats the working timer', () => {
    expect(elapsed(12_400)).toBe('12s');
    expect(elapsed(125_000)).toBe('2m 05s');
    expect(elapsed(3_780_000)).toBe('1h 03m');
    expect(elapsed(-5)).toBe('0s');
  });
});

describe('editState', () => {
  it('says applied only once the call completed', () => {
    expect(editState('awaiting-permission', false, false)).toBe('needs your approval');
    expect(editState('running', false, false)).toBe('applying…');
    expect(editState('failed', false, false)).toBe('not applied');
    expect(editState('completed', false, true)).toBe('applied in worktree');
    expect(editState('completed', true, false)).toBe('reverted');
  });
});

describe('orderItems', () => {
  const t = (s: number) => new Date(Date.UTC(2026, 11, 9, 10, 0, s)).toISOString();
  const u = (id: string, s: number, extra: object = {}): ChatItem => ({
    kind: 'user',
    id,
    at: t(s),
    text: id,
    source: 'desktop',
    ...extra,
  });
  const a = (id: string, s: number): ChatItem => ({ kind: 'agent', id, at: t(s), text: id });
  it('keeps queued and not-sent messages after the live turn, hides discarded ones', () => {
    const { main, pending } = orderItems([
      u('go', 0),
      a('a1', 1),
      u('q', 2, { delivery: 'queued' }),
      a('a2', 3),
      u('x', 4, { delivery: 'discarded' }),
      u('n', 5, { delivery: 'not-sent' }),
    ]);
    expect(main.map((i) => i.id)).toEqual(['go', 'a1', 'a2']);
    expect(pending.map((i) => i.id)).toEqual(['q', 'n']);
  });
  it('puts a delivered queued message where the agent received it', () => {
    const { main } = orderItems([
      u('go', 0),
      a('a1', 1),
      u('q', 2, { delivery: 'sent', sentAt: t(4) }),
      a('a2', 3),
      a('reply', 5),
    ]);
    expect(main.map((i) => i.id)).toEqual(['go', 'a1', 'a2', 'q', 'reply']);
  });
});

describe('sameTitleTags', () => {
  const ses = (id: string, title: string, provider: 'claude' | 'codex', wt = '/r/app'): SessionSummary => ({
    id,
    repoId: 'r',
    worktreePath: wt,
    provider,
    backend: provider === 'claude' ? 'claude-acp' : 'codex-acp',
    title,
    state: 'idle',
    mode: 'ask',
    origin: 'user',
    depth: 0,
    autoDelegate: false,
    createdAt: id,
    updatedAt: id,
  });
  it('tags repeated titles by agent, then worktree, then order', () => {
    expect([
      ...sameTitleTags([ses('1', 'Fix', 'claude'), ses('2', 'Fix', 'codex'), ses('3', 'Other', 'codex')]),
    ]).toEqual([
      ['1', 'Claude Code'],
      ['2', 'Codex'],
    ]);
    expect([...sameTitleTags([ses('1', 'Fix', 'codex'), ses('2', 'fix', 'codex', '/r/app.wt/b')])]).toEqual([
      ['1', 'app'],
      ['2', 'b'],
    ]);
    expect([...sameTitleTags([ses('1', 'Fix', 'codex'), ses('2', 'Fix', 'codex')])]).toEqual([['2', '#2']]);
    expect([
      ...sameTitleTags([ses('1', 'Fix', 'codex'), ses('2', 'Fix', 'codex'), ses('3', 'Fix', 'claude')]),
    ]).toEqual([
      ['1', 'Codex'],
      ['2', 'Codex #2'],
      ['3', 'Claude Code'],
    ]);
  });
});

describe('per-turn model', () => {
  it('a turn takes the model its agent items report', () => {
    const at = '2026-12-09T10:00:00.000Z';
    const blocks = groupTimeline([
      { kind: 'user', id: 'u1', at, text: 'a', source: 'desktop' },
      { kind: 'agent', id: 'a1', at, text: 'x', model: 'haiku' },
      { kind: 'user', id: 'u2', at, text: 'b', source: 'desktop' },
      { kind: 'agent', id: 'a2', at, text: 'y' },
    ]);
    const turns = blocks.filter((b) => b.t === 'turn');
    expect(turns.map((b) => (b.t === 'turn' ? b.model : 'x'))).toEqual(['haiku', undefined]);
  });
});

describe('modelLabel', () => {
  it('names ids the backend did not list', () => {
    expect(modelLabel('claude-opus-5-5', [])).toBe('Opus 5.5');
    expect(modelLabel('claude-haiku-5-5-20261101', undefined)).toBe('Haiku 5.5');
    expect(modelLabel('claude-fable-5', undefined)).toBe('Fable 5');
    expect(modelLabel('haiku', undefined)).toBe('Haiku');
    expect(modelLabel('gpt-codex-mini', undefined)).toBe('gpt-codex-mini');
    expect(modelLabel('opus', [{ id: 'opus', label: 'Opus (latest)' }])).toBe('Opus (latest)');
  });
});

describe('chat order repair', () => {
  const ts = (s: number) => new Date(Date.UTC(2026, 11, 9, 17, 0, 0) + s * 1000).toISOString();
  const u = (id: string, s: number, extra: Partial<Extract<ChatItem, { kind: 'user' }>> = {}): ChatItem => ({
    kind: 'user',
    id,
    at: ts(s),
    text: id,
    source: 'desktop',
    ...extra,
  });
  const a = (id: string, s: number, text: string): ChatItem => ({ kind: 'agent', id, at: ts(s), text });

  it('drops a reply re-emitted after the newest prompt (transcript re-read) and keeps true order', () => {
    const items = [
      u('p1', 1),
      a('hook-uuid', 5, 'First reply'),
      u('p2', 20),
      // resume re-read: same reply, transcript id, appended after the newest prompt
      a('rec1:0', 5, 'First reply'),
      a('rec2:0', 25, 'Second reply'),
    ];
    expect(repairItems(items).map((i) => i.id)).toEqual(['p1', 'hook-uuid', 'p2', 'rec2:0']);
  });

  it('drops a late transcript copy of a Stop fallback reply that landed 30 ms apart', () => {
    const items = [u('p1', 1), a('fb', 10.111, 'Reply'), u('p2', 10.3), a('rec:0', 10.081, 'Reply')];
    expect(repairItems(items).map((i) => i.id)).toEqual(['p1', 'rec:0', 'p2']);
  });

  it('keeps a repeated short reply from a later turn', () => {
    const items = [u('p1', 1), a('a1', 2, 'Done.'), u('p2', 60), a('a2', 61, 'Done.')];
    expect(repairItems(items)).toHaveLength(4);
  });

  it('a sent queued prompt lands after the reply that was running, even with scrambled storage', () => {
    const items = [
      u('p1', 1),
      u('q', 3, { delivery: 'sent', sentAt: ts(22) }),
      a('r1', 20, 'Reply to p1'),
      a('old', 2, 'Early note'),
      a('r2', 30, 'Reply to q'),
    ];
    expect(orderItems(items).main.map((i) => i.id)).toEqual(['p1', 'old', 'r1', 'q', 'r2']);
  });
});

describe('TodoWrite rows', () => {
  it('are hidden from the timeline (the plan card shows them)', () => {
    const todo = tool('other');
    if (todo.kind === 'tool') todo.toolCall.title = 'TodoWrite';
    const blocks = groupTimeline([user('go'), todo, agent('done')]);
    const turn = blocks[1];
    expect(turn?.t === 'turn' && turn.parts.some((p) => p.t === 'item' && p.item.id === todo.id)).toBe(false);
    expect(JSON.stringify(blocks)).not.toContain('TodoWrite');
  });
});

describe('lanes in the timeline', () => {
  const t = (s: number) => new Date(Date.UTC(2026, 11, 9, 10, 0, 0) + s * 1000).toISOString();
  const u = (id: string, s: number): ChatItem => ({
    kind: 'user',
    id,
    at: t(s),
    text: id,
    source: 'desktop',
  });
  const a = (id: string, s: number): ChatItem => ({ kind: 'agent', id, at: t(s), text: id });
  const call = (id: string, s: number): ChatItem => ({
    kind: 'tool',
    id,
    at: t(s),
    toolCall: {
      id,
      sessionId: 's',
      kind: 'read',
      title: `Read(${id})`,
      status: 'completed',
      startedAt: t(s),
    },
  });
  const sub = (createdAt: string): SessionSummary => ({
    id: 'sub',
    repoId: 'r',
    worktreePath: '/r',
    provider: 'claude',
    backend: 'claude-native',
    title: 'Sub-agent',
    state: 'running',
    mode: 'ask',
    origin: 'subagent',
    depth: 1,
    autoDelegate: false,
    createdAt,
    updatedAt: createdAt,
  });

  it('keeps the lanes a part of their own, never folded into "Finished"', () => {
    const items = [u('go', 0), call('r1', 5), call('r2', 10), call('r3', 20), call('r4', 25), a('done', 30)];
    const entries = withLanes(items, [{ s: sub(t(15)), depth: 0 }]);
    for (const active of [false, true]) {
      const blocks = groupTimeline(entries, active);
      const turn = blocks[1];
      if (turn?.t !== 'turn') throw new Error('no turn');
      // The board sits between the finished calls, as its own part.
      expect(turn.parts.map((p) => (p.t === 'lanes' ? 'lanes' : p.t === 'fold' ? 'fold' : 'item'))).toEqual([
        'fold',
        'lanes',
        'fold',
        'item',
      ]);
      const lanesPart = turn.parts.find((p) => p.t === 'lanes');
      expect(lanesPart?.t === 'lanes' && lanesPart.item.id).toBe('lanes:sub');
      // And no fold ever holds it.
      for (const p of turn.parts) {
        if (p.t === 'fold') expect(p.items.map((i) => i.id)).not.toContain('lanes:sub');
      }
    }
  });
});
