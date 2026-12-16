import { describe, expect, it } from 'vitest';
import {
  type ChatItem,
  commandText,
  formatTool,
  isTodoTool,
  summarizeTools,
  type ToolKind,
} from './agents.ts';

const tool = (
  n: number,
  kind: ToolKind,
  title: string,
  status: 'completed' | 'failed' | 'running' = 'completed',
): ChatItem => ({
  kind: 'tool',
  id: `i${n}`,
  at: '2026-01-01T00:00:00Z',
  toolCall: { id: `t${n}`, sessionId: 's', kind, title, status, startedAt: `2026-01-01T00:00:0${n}Z` },
});

describe('summarizeTools', () => {
  it('keeps the last five listed calls, oldest first, and counts them all', () => {
    const items: ChatItem[] = [
      { kind: 'user', id: 'u', at: 'x', text: 'hi', source: 'desktop' },
      ...[1, 2, 3, 4, 5, 6, 7].map((n) => tool(n, 'execute', `cmd ${n}`)),
      tool(8, 'think', 'thinking'),
      tool(9, 'agent', 'Task'),
    ];
    const { recent, total } = summarizeTools(items);
    expect(total).toBe(7);
    expect(recent.map((r) => r.title)).toEqual(['cmd 3', 'cmd 4', 'cmd 5', 'cmd 6', 'cmd 7']);
    expect(recent[0]).toMatchObject({ id: 'i3', status: 'completed', at: '2026-01-01T00:00:03Z' });
  });

  it('carries the live status of the newest call', () => {
    const { recent } = summarizeTools([tool(1, 'execute', 'a', 'failed'), tool(2, 'read', 'b', 'running')]);
    expect(recent.map((r) => r.status)).toEqual(['failed', 'running']);
  });

  it('is empty without tool calls', () => {
    expect(summarizeTools([])).toEqual({ recent: [], total: 0 });
  });
});

describe('commandText', () => {
  it('unwraps Claude style titles and flattens whitespace', () => {
    expect(commandText('Bash(npm  test)')).toBe('npm test');
    expect(commandText('Read(src/a.ts)')).toBe('src/a.ts');
    expect(commandText('npx vitest\n run')).toBe('npx vitest run');
    expect(commandText('rm -rf dist/')).toBe('rm -rf dist/');
  });
});

describe('formatTool', () => {
  const f = (kind: string, title: string) => formatTool(kind, title);
  it('shows shell commands as themselves, in mono', () => {
    expect(f('execute', 'Bash(rm -rf dist)')).toEqual({ text: 'rm -rf dist', mono: true });
    expect(f('execute', 'npm  test')).toEqual({ text: 'npm test', mono: true });
  });
  it('says verb + file name for file tools, wrapped or bare', () => {
    expect(f('edit', 'Edit(packages/ui/src/tabs/agent/Chat.tsx)')).toEqual({
      text: 'Edit Chat.tsx',
      mono: false,
    });
    expect(f('edit', 'Write(a/b/new.ts)').text).toBe('Write new.ts');
    expect(f('read', 'src/a.ts').text).toBe('Read a.ts');
    expect(f('delete', 'src/old.ts').text).toBe('Delete old.ts');
    expect(f('edit', 'Edit(packages/ui/src/tabs/agent/Chat…').text).toBe('Edit Chat…');
  });
  it('quotes search patterns', () => {
    expect(f('search', 'Grep(foo.*bar)').text).toBe('Search "foo.*bar"');
    expect(f('search', '**/*.ts').text).toBe('Search "**/*.ts"');
  });
  it('shows the host of a fetch', () => {
    expect(f('fetch', 'WebFetch(https://docs.example.com/a/b?q=1)').text).toBe('docs.example.com');
    expect(f('fetch', 'https://x.org/y').text).toBe('x.org');
  });
  it('names sub-agents by their task', () => {
    expect(f('agent', 'Agent(Review the diff)').text).toBe('Sub-agent: Review the diff');
    expect(f('other', 'Task(Find usages)').text).toBe('Sub-agent: Find usages');
  });
  it('shortens MCP tools to their tool name', () => {
    expect(f('other', 'browser_click(ref=e3)')).toEqual({ text: 'browser_click', mono: false });
    expect(f('other', 'mcp__srv__do_thing(x)').text).toBe('do_thing');
  });
  it('lists readable titles in the sidebar summary and skips TodoWrite', () => {
    const { recent, total } = summarizeTools([
      tool(1, 'edit', 'Edit(src/Chat.tsx)'),
      tool(2, 'execute', 'Bash(rm -rf dist)'),
      tool(3, 'other', 'TodoWrite'),
    ]);
    expect(total).toBe(2);
    expect(recent.map((r) => [r.title, r.mono])).toEqual([
      ['Edit Chat.tsx', undefined],
      ['rm -rf dist', true],
    ]);
    expect(isTodoTool({ kind: 'other', title: 'TodoWrite' })).toBe(true);
    expect(isTodoTool({ kind: 'execute', title: 'TodoWrite' })).toBe(false);
  });
});

describe('formatTool questions', () => {
  it('calls the question tool what it is', () => {
    expect(formatTool('other', 'AskUserQuestion').text).toBe('Question for you');
    expect(formatTool('other', 'AskUserQuestion(Station)').text).toBe('Question for you');
  });
});

describe('formatTool titles that already name the step', () => {
  it('says the verb once', () => {
    expect(formatTool('edit', 'Edit README.md').text).toBe('Edit README.md');
    expect(formatTool('read', 'Read src/my file.ts').text).toBe('Read my file.ts');
    expect(formatTool('read', 'Read(Read me.md)').text).toBe('Read Read me.md');
    expect(formatTool('edit', 'editor.ts').text).toBe('Edit editor.ts');
  });
});

describe('formatTool shell commands', () => {
  it('drops a leading cd into the project folder', () => {
    expect(formatTool('execute', 'Bash(cd /Users/me/proj/app && npm test 2>&1 | tail -5)').text).toBe(
      'npm test 2>&1 | tail -5',
    );
    expect(formatTool('execute', 'cd "/a b/c" ; ls').text).toBe('ls');
    expect(formatTool('execute', 'cd /tmp').text).toBe('cd /tmp');
  });
});
