import type { Connector } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import {
  connectorDetail,
  draftOf,
  draftProblem,
  draftWarning,
  EMPTY_DRAFT,
  joinCommand,
  parseSnippet,
  pastedSetup,
  proposedDraft,
  readSetup,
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
    expect(toSaveParams(d, { name: 'magic', revision: 'reviewed' })).toEqual({
      replaces: 'magic',
      revision: 'reviewed',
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
    expect(draftProblem(ok, ['Magic'])).toMatch(/taken/);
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

describe('readSetup', () => {
  const saved = EMPTY_DRAFT;
  const config = JSON.stringify({
    mcpServers: {
      docs: { command: 'npx', args: ['-y', '@team/docs'], env: { TEAM_KEY: 'k' } },
    },
  });

  it('fills the form from an address or a command line and leaves the text as typed', () => {
    const address = readSetup('https://mcp.sentry.dev/mcp', EMPTY_DRAFT, saved, false);
    expect(address.text).toBe('https://mcp.sentry.dev/mcp');
    expect(address.draft).toMatchObject({
      name: 'sentry',
      transport: 'http',
      url: 'https://mcp.sentry.dev/mcp',
      command: '',
    });
    const command = readSetup('uvx mcp-server-git', EMPTY_DRAFT, saved, false);
    expect(command.text).toBe('uvx mcp-server-git');
    expect(command.draft).toMatchObject({
      name: 'mcp-server-git',
      transport: 'stdio',
      command: 'uvx mcp-server-git',
      url: '',
    });
  });

  it('takes the name and the keys out of a config, and leaves only the command in the field', () => {
    const read = readSetup(config, EMPTY_DRAFT, saved, false);
    expect(read.text).toBe('npx -y @team/docs');
    expect(read.draft).toMatchObject({
      name: 'docs',
      transport: 'stdio',
      command: 'npx -y @team/docs',
      secrets: [{ key: 'TEAM_KEY', value: 'k', kept: false }],
    });
  });

  it('keeps a name the user typed', () => {
    const typed = { ...EMPTY_DRAFT, name: 'our-docs' };
    expect(readSetup(config, typed, saved, true).draft.name).toBe('our-docs');
    expect(readSetup('https://mcp.sentry.dev/mcp', typed, saved, true).draft.name).toBe('our-docs');
  });

  it('reads an address that ends in /sse as the older transport', () => {
    const read = readSetup('https://example.test/sse', EMPTY_DRAFT, saved, false);
    expect(read.draft).toMatchObject({ transport: 'sse', url: 'https://example.test/sse' });
  });

  it('keeps the transport an unchanged saved address was saved with', () => {
    const savedSse = { ...EMPTY_DRAFT, transport: 'sse' as const, url: 'https://example.test/mcp' };
    expect(readSetup('https://example.test/mcp', EMPTY_DRAFT, savedSse, false).draft.transport).toBe('sse');
    // A different address is read on its own terms.
    expect(readSetup('https://other.test/mcp', EMPTY_DRAFT, savedSse, false).draft.transport).toBe('http');
    const savedHttp = { ...EMPTY_DRAFT, transport: 'http' as const, url: 'https://example.test/sse' };
    expect(readSetup('https://example.test/sse', EMPTY_DRAFT, savedHttp, false).draft.transport).toBe('http');
  });

  it('drops the keys of the other kind when the setup changes from a command to an address', () => {
    const typed = {
      ...EMPTY_DRAFT,
      transport: 'stdio' as const,
      command: 'npx -y old',
      secrets: [{ key: 'OLD', value: '', kept: true }],
    };
    const read = readSetup('https://example.test/mcp', typed, saved, true);
    expect(read.draft.secrets).toEqual([]);
    // The same kind keeps what was entered.
    const same = readSetup('npx -y new', typed, saved, true);
    expect(same.draft.secrets).toEqual(typed.secrets);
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

describe('guidance', () => {
  it('warns about a setup command saved as the server (the “21st login” mistake)', () => {
    expect(draftWarning({ ...EMPTY_DRAFT, name: 'x', command: '21st login' })).toContain('“login”');
    expect(draftWarning({ ...EMPTY_DRAFT, name: 'x', command: 'npx @21st-dev/cli@latest init' })).toContain(
      '“init”',
    );
    expect(draftWarning({ ...EMPTY_DRAFT, name: 'x', command: 'npx -y @playwright/mcp@latest' })).toBeNull();
    // A server whose own sub-command is `mcp` is left alone.
    expect(draftWarning({ ...EMPTY_DRAFT, name: 'x', command: 'gh mcp add' })).toBeNull();
  });

  it('warns about a key sent over plain http, except to this computer', () => {
    const web = { ...EMPTY_DRAFT, name: 'x', transport: 'http' as const };
    expect(draftWarning({ ...web, url: 'http://mcp.example.com/mcp' })).toContain('Unencrypted HTTP');
    expect(draftWarning({ ...web, url: 'http://localhost:3000/mcp' })).toBeNull();
    expect(draftWarning({ ...web, url: 'https://mcp.example.com/mcp' })).toBeNull();
  });

  it('starts empty and requires fresh credentials for an agent proposal', () => {
    expect(EMPTY_DRAFT).toMatchObject({ name: '', command: '', url: '', secrets: [] });
    const draft = proposedDraft({
      id: 'r',
      sessionId: 's',
      name: 'docs',
      transport: 'http',
      url: 'https://example.org/mcp',
      keys: ['Authorization'],
    });
    expect(draftProblem(draft)).toContain('Authorization');
    expect(draft.secrets[0]?.kept).toBe(false);
    const ready = { ...draft, secrets: draft.secrets.map((r) => ({ ...r, value: 'Bearer token' })) };
    expect(draftProblem(ready)).toBeNull();
    expect(toSaveParams(ready).connector.headers).toEqual({ Authorization: 'Bearer token' });
    expect(draftProblem(ready, ['Docs'])).toMatch(/taken/);
  });

  it('keeps command arguments together when reviewing an agent proposal', () => {
    const args = ['-y', 'server', '/some folder', '{"mode":"read"}', "user's docs"];
    const draft = proposedDraft({
      id: 'r',
      sessionId: 's',
      name: 'local',
      transport: 'stdio',
      command: 'npx',
      args,
    });
    expect(toSaveParams(draft).connector).toMatchObject({ command: 'npx', args });
  });
});

describe('setup lines are not servers', () => {
  const line = 'npm i -g @21st-dev/cli && 21st login';
  it('a pasted setup line does not fill the form, and says what to do instead', () => {
    expect(parseSnippet(line)).toBeNull();
    expect(pastedSetup(line)).toContain('Run this once in the terminal');
    expect(pastedSetup('brew install some-tool')).not.toBeNull();
    // Real server commands and addresses are not mistaken for one.
    for (const ok of ['npx -y @playwright/mcp@latest', 'uvx mcp-server-git', 'https://mcp.example.com/mcp'])
      expect(pastedSetup(ok), ok).toBeNull();
    expect(parseSnippet('npx -y @playwright/mcp@latest')?.command).toBe('npx -y @playwright/mcp@latest');
  });

  it('sees through paths, options and a `claude mcp add … --` wrapper, and leaves real servers alone', () => {
    const d = { ...EMPTY_DRAFT, name: 'x' };
    expect(draftProblem({ ...d, command: '/usr/local/bin/npm --global install some-cli' })).toContain(
      '“npm install”',
    );
    expect(draftProblem({ ...d, command: 'uv tool install some-cli' })).toContain('“uv tool install”');
    expect(parseSnippet('claude mcp add x -- npm install -g some-cli')).toBeNull();
    expect(pastedSetup('claude mcp add x -- npm install -g some-cli')).not.toBeNull();
    expect(parseSnippet('claude mcp add x -- npx -y some-server')?.command).toBe('npx -y some-server');
    for (const ok of [
      'uv tool run mcp-server-git',
      'node server.js --delimiter ;',
      'npx -y pkg install-mode',
    ])
      expect(draftProblem({ ...d, command: ok }), ok).toBeNull();
  });

  it('cannot be saved as a command typed by hand either', () => {
    const d = { ...EMPTY_DRAFT, name: 'x' };
    expect(draftProblem({ ...d, command: line })).toContain('“&&”');
    expect(draftProblem({ ...d, command: 'npm install -g some-cli' })).toContain('“npm install”');
    expect(draftProblem({ ...d, command: 'node server.js --flag "a && b"' })).toBeNull();
  });
});

it('reads Codex TOML with comments, multiline arguments and credential names', () => {
  const draft = parseSnippet(`# user config
[mcp_servers."Team Docs"] # local
command = 'npx'
args = [
  '-y', # package follows
  "@team/docs"
]
enabled = false
env_vars = ["TEAM"]
[mcp_servers."Team Docs".env]
REGION = "test#one"
`);
  expect(draft).toMatchObject({
    name: 'Team-Docs',
    command: 'npx -y @team/docs',
    transport: 'stdio',
    enabled: false,
    secrets: [
      { key: 'REGION', value: 'test#one' },
      { key: 'TEAM', value: '', kept: false },
    ],
  });
  expect(
    parseSnippet(`[mcp_servers.docs]
url = "https://docs.test/mcp"
http_headers = { "X-Test" = "value,with comma" }
bearer_token_env_var = "LOCAL_TOKEN"
`),
  ).toMatchObject({
    url: 'https://docs.test/mcp',
    secrets: [
      { key: 'X-Test', value: 'value,with comma' },
      { key: 'Authorization', value: '', kept: false },
    ],
  });
  expect(parseSnippet("[mcp_servers.docs]\ncommand = 'npx'\nargs = [1]")).toBeNull();
});

it.each([
  '[mcp_servers.docs]\ncommand = "node"\nenabled = false',
  '{"mcpServers":{"docs":{"command":"node","enabled":false}}}',
  '{"docs":{"url":"https://example.test/mcp","enabled":false}}',
])('keeps pasted disabled configurations off when reviewed or edited', (snippet) => {
  const { draft, text } = readSetup(snippet, EMPTY_DRAFT, EMPTY_DRAFT, false);
  expect(draft.enabled).toBe(false);
  expect(readSetup(text, draft, EMPTY_DRAFT, false).draft.enabled).toBe(false);
  expect(toSaveParams(draft).connector.enabled).toBe(false);
});

it('honours an explicit enabled flag when replacing the pasted config', () => {
  const off = { ...EMPTY_DRAFT, enabled: false };
  expect(readSetup('{"command":"node","enabled":true}', off, off, false).draft.enabled).toBe(true);
});
