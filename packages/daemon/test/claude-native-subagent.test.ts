import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildSubagentItems,
  locateSubagentFile,
  parseSubagentLine,
  subagentHistory,
  subagentRun,
  subagentTitle,
} from '../src/modules/agents/claude-native/subagent.ts';
import { SIDECHAIN } from './claude-native-helpers.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('sub-agent transcript', () => {
  it('maps the task prompt, thinking, replies and tool calls; ignores noise', () => {
    const items = buildSubagentItems(`${SIDECHAIN}\nnot json\n`, 'child', '/repo');
    expect(items.map((i) => [i.kind, i.id])).toEqual([
      ['user', 'sub:u0'],
      ['thought', 'a-th:0'],
      ['agent', 'a-tx:0'],
      ['tool', 'tool:toolu_1'],
      ['tool', 'tool:toolu_2'],
      ['agent', 'a-fin:0'],
    ]);
    expect(items[0]).toMatchObject({ text: 'Find where stations are searched.', source: 'desktop' });
    expect(items[3]).toMatchObject({ toolCall: { kind: 'search', status: 'completed', output: '3 files' } });
    // No result in the file: the sub-agent is over, so the call is cancelled, not "running".
    expect(items[4]).toMatchObject({ toolCall: { kind: 'execute', status: 'cancelled' } });
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
  });

  it('preserves a shortened message between tool runs in rebuilt chat', () => {
    const record = (uuid: string, block: object, staysIfReplyIsCut?: boolean) =>
      JSON.stringify({
        type: 'assistant',
        uuid,
        isSidechain: true,
        staysIfReplyIsCut,
        message: { content: [block] },
      });
    const text = [
      record('read', { type: 'tool_use', id: 'read', name: 'Read', input: { file_path: '/repo/sample' } }),
      record('thought', { type: 'thinking', thinking: 'Check the sample.' }),
      record('progress', { type: 'thinking', thinking: 'The first check passed.' }, true),
      record('search', { type: 'tool_use', id: 'search', name: 'Grep', input: { pattern: 'sample' } }),
    ].join('\n');
    expect(buildSubagentItems(text, 'child', '/repo')).toMatchObject([
      { kind: 'tool', id: 'tool:read' },
      { kind: 'thought', id: 'thought:0' },
      { kind: 'agent', id: 'progress:0', text: 'The first check passed.', shortened: true },
      { kind: 'tool', id: 'tool:search' },
    ]);
  });

  it('reads the model and effort it really runs at; Claude Code’s own stand-in replies say nothing', () => {
    const rec = (uuid: string, model: string, effort?: string) =>
      JSON.stringify({
        type: 'assistant',
        uuid,
        isSidechain: true,
        ...(effort ? { effort } : {}),
        message: { role: 'assistant', model, content: [{ type: 'text', text: 'x' }] },
      });
    expect(parseSubagentLine(rec('r1', 'claude-haiku-5-5', 'low'))).toContainEqual({
      kind: 'run',
      id: 'run:r1',
      model: 'haiku',
      effort: 'low',
    });
    expect(parseSubagentLine(rec('r2', '<synthetic>'))).toEqual([]);
    const text = [rec('a', 'claude-opus-5-5', 'high'), 'not json', rec('b', 'claude-opus-5-5', 'medium')];
    expect(subagentRun([...text, rec('c', '<synthetic>')].join('\n'))).toEqual({
      model: 'opus',
      effort: 'medium',
    });
    expect(subagentRun(rec('d', 'claude-opus-5-5'))).toEqual({ model: 'opus' });
  });

  it('finds model and effort at the end of a transcript too large to read whole', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sub-big-'));
    dirs.push(root);
    const file = path.join(root, 'agent-big.jsonl');
    const last = SIDECHAIN.replaceAll('"type":"assistant"', '"type":"assistant","effort":"high"');
    writeFileSync(file, `${JSON.stringify({ type: 'user', image: 'x'.repeat(9 * 1024 * 1024) })}\n${last}\n`);
    expect(await subagentHistory().run(file)).toEqual({ model: 'sonnet', effort: 'high' });
    expect(await subagentHistory().run(path.join(root, 'none.jsonl'))).toBeNull();
  });

  it('skips synthetic prompts and meta user records', () => {
    const line = (r: unknown) => parseSubagentLine(JSON.stringify(r));
    expect(
      line({ type: 'user', uuid: 'q', message: { content: '<task-notification>x</task-notification>' } }),
    ).toEqual([]);
    expect(line({ type: 'user', uuid: 'q', isMeta: true, message: { content: 'hello' } })).toEqual([]);
  });

  it('finds the file by agent id, and by agent type + start time when the name does not match', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sub-root-'));
    dirs.push(root);
    const sub = path.join(root, 'projects', '-repo', 'sess-1', 'subagents');
    mkdirSync(sub, { recursive: true });
    writeFileSync(path.join(sub, 'agent-a1.jsonl'), SIDECHAIN);
    expect(await locateSubagentFile({ root, parentSessionId: 'sess-1', agentId: 'a1' })).toBe(
      path.join(sub, 'agent-a1.jsonl'),
    );
    expect(await locateSubagentFile({ root, parentSessionId: 'other', agentId: 'a1' })).toBeNull();
    // Renamed file, same agent type, created within seconds of the session.
    writeFileSync(path.join(sub, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'Explore' }));
    expect(
      await locateSubagentFile({
        root,
        parentSessionId: 'sess-1',
        agentId: 'zzz',
        agentType: 'Explore',
        createdAt: '2026-01-01T10:00:03.000Z',
      }),
    ).toBe(path.join(sub, 'agent-a1.jsonl'));
    expect(
      await locateSubagentFile({
        root,
        parentSessionId: 'sess-1',
        agentId: 'zzz',
        agentType: 'Plan',
        createdAt: '2026-01-01T10:00:03.000Z',
      }),
    ).toBeNull();
  });
});

describe('backfill after a restart', () => {
  it('a finished sub-agent saved without its transcript gets prompt, thinking and replies once; no doubled report', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sub-bf-'));
    dirs.push(root);
    const claude = path.join(root, 'claude');
    const data = path.join(root, 'data');
    const sub = path.join(claude, 'projects', '-repo', 'sess-1', 'subagents');
    mkdirSync(sub, { recursive: true });
    mkdirSync(path.join(data, 'sessions'), { recursive: true });
    writeFileSync(path.join(sub, 'agent-ag1.jsonl'), SIDECHAIN);
    const base = {
      repoId: 'r',
      worktreePath: '/repo',
      provider: 'claude',
      backend: 'claude-native',
      mode: 'ask',
      depth: 0,
      autoDelegate: false,
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-01-01T10:00:09.000Z',
    };
    const save = (id: string, summary: object, items: object[]) =>
      writeFileSync(
        path.join(data, 'sessions', `${id}.json`),
        JSON.stringify({ summary: { id, ...base, ...summary }, items }),
      );
    save('p', { title: 'Parent', state: 'idle', externalId: 'sess-1' }, []);
    save(
      'c',
      { title: 'Explore', state: 'done', parentId: 'p', origin: 'subagent', depth: 1, externalId: 'ag1' },
      [
        {
          kind: 'tool',
          id: 'tool:toolu_1',
          at: '2026-01-01T10:00:02.500Z',
          toolCall: {
            id: 'toolu_1',
            sessionId: 'c',
            kind: 'search',
            title: 'x',
            status: 'completed',
            startedAt: '2026-01-01T10:00:02.500Z',
          },
        },
        { kind: 'agent', id: 'random-final', at: '2026-01-01T10:00:09.500Z', text: 'Found 3 files.' },
      ],
    );
    const { LiveSessionRegistry } = await import('../src/modules/sessions/live.ts');
    const { subagentHistory } = await import('../src/modules/agents/index.ts');
    const { EventBus } = await import('../src/core/events.ts');
    const { createLogger } = await import('../src/core/log.ts');
    const reg = new LiveSessionRegistry({
      dataDir: data,
      bus: new EventBus(),
      log: createLogger('test', true),
      settings: {} as never,
      subagentHistory: subagentHistory(claude),
    });
    await reg.load();
    await vi.waitFor(() => expect(reg.items('c').some((i) => i.kind === 'user')).toBe(true));
    const ids = reg.items('c').map((i) => i.id);
    expect(ids).toContain('sub:u0');
    expect(ids).toContain('a-th:0');
    expect(ids).toContain('tool:toolu_2');
    expect(new Set(ids).size).toBe(ids.length);
    // The existing final report stays; the file's copy of it is not added again.
    expect(
      reg
        .items('c')
        .filter((i) => i.kind === 'agent')
        .map((i) => i.id)
        .sort(),
    ).toEqual(['a-tx:0', 'random-final']);
    expect(reg.items('c').filter((i) => i.id === 'tool:toolu_1')).toHaveLength(1);
  });
});

describe('sub-agent titles', () => {
  it('description first, then the prompt line trimmed to ~60 chars, then the type', () => {
    expect(subagentTitle({ description: ' Fix  chat ', prompt: 'x', agentType: 'Explore' })).toBe('Fix chat');
    const t = subagentTitle({ prompt: `\n${'word '.repeat(30)}\nsecond` });
    expect(t.length).toBeLessThanOrEqual(60);
    expect(t.endsWith('…')).toBe(true);
    expect(subagentTitle({ agentType: 'Explore' })).toBe('Explore');
    expect(subagentTitle({})).toBe('Sub-agent');
  });

  it('after a restart, finished sub-agents titled with the bare type take the meta.json description; a user title stays', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sub-title-'));
    dirs.push(root);
    const claude = path.join(root, 'claude');
    const data = path.join(root, 'data');
    const sub = path.join(claude, 'projects', '-repo', 'sess-1', 'subagents');
    mkdirSync(sub, { recursive: true });
    mkdirSync(path.join(data, 'sessions'), { recursive: true });
    for (const a of ['ag1', 'ag2']) {
      writeFileSync(
        path.join(sub, `agent-${a}.jsonl`),
        SIDECHAIN.replaceAll('"type":"assistant"', '"type":"assistant","effort":"high"'),
      );
      writeFileSync(
        path.join(sub, `agent-${a}.meta.json`),
        JSON.stringify({ agentType: 'general-purpose', description: `Task for ${a}`, finished: true }),
      );
    }
    const base = {
      repoId: 'r',
      worktreePath: '/repo',
      provider: 'claude',
      backend: 'claude-native',
      mode: 'ask',
      autoDelegate: false,
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-01-01T10:00:09.000Z',
    };
    const save = (id: string, summary: object, extra: object = {}) =>
      writeFileSync(
        path.join(data, 'sessions', `${id}.json`),
        JSON.stringify({ summary: { id, ...base, ...summary }, items: [], ...extra }),
      );
    save('p', { title: 'Parent', state: 'idle', externalId: 'sess-1', depth: 0, origin: 'user' });
    const kid = { state: 'done', parentId: 'p', origin: 'subagent', depth: 1 };
    save('c1', { ...kid, title: 'general-purpose', externalId: 'ag1' });
    save('c2', { ...kid, title: 'My name', externalId: 'ag2' }, { userTitle: true });
    // Complete but for the effort, and saved with its parent's model.
    const prompt = { kind: 'user', id: 'sub:u0', at: base.createdAt, text: 'x', source: 'desktop' };
    save(
      'c3',
      { ...kid, title: 'Look', agentType: 'Explore', externalId: 'ag2', model: 'opus' },
      { items: [prompt] },
    );
    const { LiveSessionRegistry } = await import('../src/modules/sessions/live.ts');
    const { subagentHistory } = await import('../src/modules/agents/index.ts');
    const { EventBus } = await import('../src/core/events.ts');
    const { createLogger } = await import('../src/core/log.ts');
    const reg = new LiveSessionRegistry({
      dataDir: data,
      bus: new EventBus(),
      log: createLogger('test', true),
      settings: {} as never,
      subagentHistory: subagentHistory(claude),
    });
    await reg.load();
    await vi.waitFor(() => expect(reg.get('c1')?.title).toBe('Task for ag1'));
    expect(reg.get('c1')?.agentType).toBe('general-purpose');
    await vi.waitFor(() => expect(reg.items('c2').some((i) => i.kind === 'user')).toBe(true));
    expect(reg.get('c2')?.title).toBe('My name');
    await vi.waitFor(() => expect(reg.get('c3')).toMatchObject({ model: 'sonnet', effort: 'high' }));
    expect(reg.items('c3')).toHaveLength(1);
  });
});
