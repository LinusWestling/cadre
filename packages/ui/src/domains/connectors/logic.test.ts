import type { Connector } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import {
  connectorDetail,
  draftOf,
  draftProblem,
  EMPTY_DRAFT,
  joinCommand,
  parseSnippet,
  splitCommand,
  toSaveParams,
} from './logic.ts';

const stored: Connector = {
  name: 'magic',
  enabled: true,
  transport: 'stdio',
  command: 'npx',
  args: ['-y', '@21st-dev/magic@latest'],
  env: ['API_KEY'],
  headers: [],
};

describe('command lines', () => {
  it('splits on spaces and keeps quoted words together', () => {
    expect(splitCommand('  npx -y  some-server ')).toEqual(['npx', '-y', 'some-server']);
    expect(splitCommand(`node "/My Files/s.js" --name 'a b' ""`)).toEqual([
      'node',
      '/My Files/s.js',
      '--name',
      'a b',
      '',
    ]);
  });
  it('joins back to something that splits the same', () => {
    const words = ['node', '/My Files/s.js', '--flag', ''];
    expect(splitCommand(joinCommand(words[0] as string, words.slice(1)))).toEqual(words);
  });
});

describe('editing a connector', () => {
  it('a stored value left empty is kept (null), a typed one replaces it, a new row is sent', () => {
    const d = draftOf(stored);
    expect(d).toMatchObject({
      command: 'npx -y @21st-dev/magic@latest',
      secrets: [{ key: 'API_KEY', kept: true }],
    });
    expect(toSaveParams(d, 'magic')).toEqual({
      replaces: 'magic',
      connector: {
        name: 'magic',
        enabled: true,
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@21st-dev/magic@latest'],
        env: { API_KEY: null },
      },
    });
    const edited = {
      ...d,
      secrets: [
        { key: 'API_KEY', value: 'new', kept: true },
        { key: ' DEBUG ', value: '1', kept: false },
        { key: '', value: '', kept: false },
      ],
    };
    expect(toSaveParams(edited).connector.env).toEqual({ API_KEY: 'new', DEBUG: '1' });
  });

  it('sends headers for a remote server', () => {
    const d = { ...EMPTY_DRAFT, name: 'r', transport: 'http' as const, url: ' https://x.dev/mcp ' };
    expect(
      toSaveParams({ ...d, secrets: [{ key: 'Authorization', value: 'Bearer k', kept: false }] }),
    ).toEqual({
      connector: {
        name: 'r',
        enabled: true,
        transport: 'http',
        url: 'https://x.dev/mcp',
        headers: { Authorization: 'Bearer k' },
      },
    });
  });

  it('says what is missing before saving', () => {
    const ok = draftOf(stored);
    expect(draftProblem(ok)).toBeNull();
    expect(draftProblem({ ...ok, name: '' })).toMatch(/name/);
    expect(draftProblem({ ...ok, name: 'has space' })).toMatch(/letters/);
    expect(draftProblem(ok, ['Magic'])).toMatch(/Another/);
    expect(draftProblem({ ...ok, command: '  ' })).toMatch(/command/);
    expect(draftProblem({ ...ok, transport: 'http', url: 'x.dev' })).toMatch(/address/);
    expect(draftProblem({ ...ok, secrets: [{ key: 'NEW', value: '', kept: false }] })).toMatch(
      /value for NEW/,
    );
    expect(draftProblem({ ...ok, secrets: [{ key: '', value: 'v', kept: false }] })).toMatch(/no name/);
  });
});

describe('parseSnippet', () => {
  it('reads an mcpServers config with its env', () => {
    const d = parseSnippet(
      JSON.stringify({
        mcpServers: {
          '@21st-dev/magic': {
            command: 'npx',
            args: ['-y', '@21st-dev/magic@latest'],
            env: { API_KEY: 'k' },
          },
        },
      }),
    );
    expect(d).toEqual({
      name: '21st-dev-magic',
      enabled: true,
      transport: 'stdio',
      command: 'npx -y @21st-dev/magic@latest',
      url: '',
      secrets: [{ key: 'API_KEY', value: 'k', kept: false }],
    });
  });

  it('reads one entry, a bare server object and a remote server', () => {
    expect(parseSnippet('"files": { "command": "uvx", "args": ["files-mcp"] },')).toMatchObject({
      name: 'files',
      command: 'uvx files-mcp',
    });
    expect(parseSnippet('{ "command": "npx", "args": ["-y", "@acme/tools-server@1.2.0"] }')).toMatchObject({
      name: 'tools-server',
    });
    expect(
      parseSnippet('{"servers":{"docs":{"type":"sse","url":"https://d.dev/sse","headers":{"X-Key":"k"}}}}'),
    ).toMatchObject({
      name: 'docs',
      transport: 'sse',
      url: 'https://d.dev/sse',
      secrets: [{ key: 'X-Key', value: 'k', kept: false }],
    });
    expect(parseSnippet('{"x":{"httpUrl":"https://h.dev/mcp"}}')).toMatchObject({ transport: 'http' });
  });

  it('reads an address and a command line, also after `--`', () => {
    expect(parseSnippet('https://mcp.linear.app/mcp')).toMatchObject({
      name: 'linear',
      transport: 'http',
      url: 'https://mcp.linear.app/mcp',
    });
    expect(parseSnippet('npx -y @21st-dev/magic@latest')).toMatchObject({
      name: 'magic',
      transport: 'stdio',
      command: 'npx -y @21st-dev/magic@latest',
    });
    expect(parseSnippet('claude mcp add magic -- npx -y @21st-dev/magic@latest')).toMatchObject({
      name: 'magic',
      command: 'npx -y @21st-dev/magic@latest',
    });
  });

  it('gives null for what it cannot read', () => {
    for (const t of ['', '   ', '{ broken', '{"a":1}', '[1,2]', 'two\nlines'])
      expect(parseSnippet(t)).toBeNull();
  });
});

describe('connectorDetail', () => {
  it('shows the command or the host, never a value', () => {
    expect(connectorDetail(stored)).toBe('npx -y @21st-dev/magic@latest');
    expect(
      connectorDetail({ ...stored, transport: 'http', url: 'https://x.dev/mcp?key=1', command: undefined }),
    ).toBe('x.dev');
  });
});
