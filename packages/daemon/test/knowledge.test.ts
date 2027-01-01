import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Connector, envVar, HUB_MCP_NAME } from '@aieditor/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerConnectors } from '../src/modules/connectors/index.ts';
import { registerKnowledge } from '../src/modules/knowledge/index.ts';
import {
  deleteMemory,
  listMemories,
  memoryDir,
  parseMemory,
  saveMemory,
  shareMemory,
} from '../src/modules/knowledge/memory.ts';
import { agentTools, codexServersFromToml } from '../src/modules/knowledge/tools.ts';
import { device, testContext } from './support/context.ts';

let dir: string;
let home: string;
let repo: string;
const saved: Record<string, string | undefined> = {};
const setEnv = (k: string, v: string | undefined) => {
  if (!(k in saved)) saved[k] = process.env[k];
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'knowledge-'));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'repo');
  mkdirSync(home, { recursive: true });
  mkdirSync(repo, { recursive: true });
  setEnv(envVar('HOME_OVERRIDE'), home);
  setEnv('CLAUDE_CONFIG_DIR', undefined);
  setEnv('CODEX_HOME', undefined);
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dir, { recursive: true, force: true });
});

describe('agents.tools', () => {
  it('Claude: user, this-repo and .mcp.json servers, disabled ones marked, never their secrets', async () => {
    writeFileSync(
      path.join(home, '.claude.json'),
      JSON.stringify({
        mcpServers: {
          supabase: { type: 'http', url: 'https://x', headers: { Authorization: 'Bearer SECRET' } },
        },
        claudeAiMcpEverConnected: ['claude.ai Sentry'],
        projects: {
          [repo]: {
            mcpServers: { local: { command: 'node', env: { TOKEN: 'SECRET' } } },
            disabledMcpjsonServers: ['sentry'],
          },
        },
      }),
    );
    writeFileSync(
      path.join(repo, '.mcp.json'),
      JSON.stringify({ mcpServers: { sentry: { command: 'npx' } } }),
    );
    // A plugin that is on (its server comes from the plugin's .mcp.json) and one that is off.
    const plug = path.join(home, '.claude', 'plugins', 'cache', 'cf');
    mkdirSync(path.join(plug, '.claude-plugin'), { recursive: true });
    writeFileSync(
      path.join(plug, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ mcpServers: './.mcp.json' }),
    );
    writeFileSync(
      path.join(plug, '.mcp.json'),
      JSON.stringify({
        mcpServers: { cloudflare: { type: 'http', url: 'https://mcp.cf.example/mcp?key=SECRET' } },
      }),
    );
    writeFileSync(
      path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
      JSON.stringify({
        plugins: {
          'cloudflare@cf': [{ scope: 'user', installPath: plug }],
          'off@x': [{ scope: 'user', installPath: plug }],
        },
      }),
    );
    writeFileSync(
      path.join(home, '.claude', 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'cloudflare@cf': true, 'off@x': false } }),
    );
    const t = await agentTools('claude-native', repo);
    expect(t.builtin.map((b) => b.name)).toContain('Bash');
    expect(t.builtin.every((b) => b.about.length > 0)).toBe(true);
    expect(t.mcp.map((s) => [s.name, s.transport, s.scope, s.disabled ?? false])).toEqual([
      [HUB_MCP_NAME, 'stdio', 'app', false],
      ['supabase', 'http', 'user', false],
      ['local', 'stdio', 'repo', false],
      ['sentry', 'stdio', 'repo', true],
      ['cloudflare', 'http', 'plugin', false],
      ['Sentry', 'http', 'cloud', false],
    ]);
    expect(t.mcp.find((m) => m.name === 'cloudflare')?.detail).toBe('mcp.cf.example');
    expect(JSON.stringify(t)).not.toContain('SECRET');
  });

  it('Codex: [mcp_servers.*] tables of config.toml', () => {
    const toml =
      '[model]\nx = 1\n[mcp_servers.docs]\ncommand = "npx"\n[mcp_servers."remote one"]\nurl = "https://x"\nenabled = false\n';
    expect(codexServersFromToml(toml, '~/.codex/config.toml')).toEqual([
      { name: 'docs', transport: 'stdio', source: '~/.codex/config.toml', scope: 'user' },
      {
        name: 'remote one',
        transport: 'http',
        source: '~/.codex/config.toml',
        scope: 'user',
        disabled: true,
      },
    ]);
  });

  it('a CLI with nothing known says so', async () => {
    const t = await agentTools('kimi-acp', repo);
    expect(t.mcp.map((s) => s.name)).toEqual([HUB_MCP_NAME]);
    expect(t.note).toBeTruthy();
  });
});

describe('memory store', () => {
  it('reads type from metadata, keeps MEMORY.md in step on create, edit and delete', async () => {
    expect(parseMemory('---\nname: a\ndescription: "b: c"\nmetadata:\n  type: feedback\n---\nbody')).toEqual({
      name: 'a',
      description: 'b: c',
      type: 'feedback',
      body: 'body',
    });
    const created = await saveMemory(repo, {
      type: 'project',
      name: 'Commit only when asked',
      description: 'Leave changes for review',
      body: 'Why: the user reviews first.',
    });
    expect(created.dir).toBe(memoryDir(repo));
    const m = created.memories[0];
    expect(m).toMatchObject({
      id: 'commit-only-when-asked.md',
      type: 'project',
      name: 'Commit only when asked',
    });
    const index = () => readFileSync(path.join(memoryDir(repo), 'MEMORY.md'), 'utf8');
    expect(index()).toBe(
      '- [Commit only when asked](commit-only-when-asked.md) — Leave changes for review\n',
    );

    await saveMemory(repo, {
      id: m?.id,
      type: 'feedback',
      name: 'Commit only when asked',
      description: 'Ask first',
      body: 'x',
    });
    expect(index()).toBe('- [Commit only when asked](commit-only-when-asked.md) — Ask first\n');
    expect((await listMemories(repo)).memories[0]).toMatchObject({ type: 'feedback', body: 'x' });

    await shareMemory(repo, 'commit-only-when-asked.md');
    await shareMemory(repo, 'commit-only-when-asked.md');
    expect(readFileSync(path.join(repo, 'AGENTS.md'), 'utf8')).toBe(
      '## Shared memory\n\n- **Commit only when asked**: Ask first\n',
    );

    expect((await deleteMemory(repo, 'commit-only-when-asked.md')).memories).toEqual([]);
    expect(index()).toBe('');
  });
});

describe('skills only Claude sees', () => {
  it("lists Claude's own skill folders and enabled plugins' skills, not our links", async () => {
    const { scanClaudeOwn } = await import('../src/modules/skills/scan.ts');
    const { symlinkSync } = await import('node:fs');
    const claudeDir = path.join(home, '.claude');
    const own = path.join(claudeDir, 'skills', 'storefront');
    mkdirSync(own, { recursive: true });
    writeFileSync(path.join(own, 'SKILL.md'), '---\nname: storefront\ndescription: Store screenshots\n---\n');
    const shared = path.join(home, '.agents', 'skills', 'notes');
    mkdirSync(shared, { recursive: true });
    writeFileSync(path.join(shared, 'SKILL.md'), '---\nname: notes\ndescription: x\n---\n');
    symlinkSync(shared, path.join(claudeDir, 'skills', 'notes'));
    const plug = path.join(dir, 'plug');
    mkdirSync(path.join(plug, 'skills', 'wrangler'), { recursive: true });
    writeFileSync(
      path.join(plug, 'skills', 'wrangler', 'SKILL.md'),
      '---\nname: wrangler\ndescription: Deploy\n---\n',
    );
    const got = await scanClaudeOwn('user', { home, claudeDir }, [{ name: 'cloudflare', dir: plug }]);
    expect(got.map((s) => [s.name, s.source, s.plugin, s.description, s.linkedInto])).toEqual([
      ['storefront', 'claude', undefined, 'Store screenshots', ['claude']],
      ['wrangler', 'plugin', 'cloudflare', 'Deploy', ['claude']],
    ]);
  });
});

describe('agents.mcpImport', () => {
  it('reads user and project configs without returning credentials, arguments or executable paths', async () => {
    const t = await testContext({ dataDir: dir });
    const project = await t.repos.open(repo, true);
    const connectors = registerConnectors(t.router, t.ctx);
    registerKnowledge(t.router, t.ctx, { connectors: connectors.list });
    expect(
      await t.call('connectors.save', {
        connector: { name: 'Docs', enabled: true, transport: 'http', url: 'https://docs.example/mcp' },
      }),
    ).toMatchObject({ ok: true });
    const remote = `[mcp_servers.docs] # enabled in Codex
url = 'https://DOCS.example/mcp/'
bearer_token_env_var = "SECRET_ENV_NAME"
[mcp_servers.docs.http_headers]
X-API-Key = "PRIVATE-CODEX-HEADER"
`;
    mkdirSync(path.join(home, '.codex'));
    writeFileSync(path.join(home, '.codex', 'config.toml'), remote);
    mkdirSync(path.join(repo, '.codex'));
    writeFileSync(
      path.join(repo, '.codex', 'config.toml'),
      `[mcp_servers.repo]
command = 'LOCAL-PATH/PRIVATE-PROGRAM'
args = [
  '--token', # don't return command arguments
  "PRIVATE-ARGUMENT"
]
enabled = false
[mcp_servers.repo.env]
TOKEN = 'PRIVATE-ENV'
`,
    );
    writeFileSync(
      path.join(home, '.claude.json'),
      JSON.stringify({
        projects: {
          [project.path]: {
            mcpServers: { local: { command: 'npx', args: ['--token', 'PRIVATE-CLAUDE-ARG'] } },
            disabledMcpjsonServers: ['shared'],
          },
        },
      }),
    );
    writeFileSync(
      path.join(repo, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          shared: {
            type: 'sse',
            url: 'https://user:PRIVATE-USERINFO@other.test/PRIVATE-PATH?k=PRIVATE-QUERY',
          },
        },
      }),
    );
    mkdirSync(path.join(home, '.gemini'));
    writeFileSync(
      path.join(home, '.gemini', 'settings.json'),
      JSON.stringify({
        mcpServers: { user: { command: 'docs-server' } },
      }),
    );
    mkdirSync(path.join(repo, '.gemini'));
    writeFileSync(
      path.join(repo, '.gemini', 'settings.json'),
      JSON.stringify({
        mcpServers: {
          project: { httpUrl: 'https://gemini.test/api/mcp', headers: { Authorization: 'PRIVATE-GEMINI' } },
        },
      }),
    );
    const params = { repoId: project.id };
    expect(await t.call('agents.mcpImport', params, device)).toMatchObject({ error: { code: 'forbidden' } });
    const result = await t.call('agents.mcpImport', params);
    expect(result).toMatchObject({
      ok: true,
      result: [
        {
          provider: 'codex',
          scope: 'user',
          name: 'docs',
          url: 'https://docs.example/mcp/',
          keys: ['X-API-Key', 'Authorization'],
          matchingServers: ['Docs'],
        },
        { provider: 'codex', scope: 'repo', name: 'repo', enabled: false, keys: ['TOKEN'] },
        { provider: 'claude', scope: 'repo', name: 'local', transport: 'stdio' },
        { provider: 'claude', scope: 'repo', name: 'shared', transport: 'sse', enabled: false },
        { provider: 'gemini', scope: 'user', name: 'user', command: 'docs-server' },
        { provider: 'gemini', scope: 'repo', name: 'project', transport: 'http', keys: ['Authorization'] },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE-|SECRET_ENV_NAME|"args"/);
    expect(await t.call('agents.mcpImport', {})).toMatchObject({
      result: [{ name: 'docs' }, { name: 'user' }],
    });
    expect(await t.call('connectors.list')).toMatchObject({ result: [{ name: 'Docs' }] });
    expect(readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')).toBe(remote);
    const tools = await agentTools('claude-acp', project.path);
    expect(JSON.stringify(tools)).not.toContain('PRIVATE-CLAUDE-ARG');
  });

  it('marks a remote Cadre connector skipped only when an unsupported transport is known', async () => {
    const servers: Connector[] = [
      {
        name: 'http',
        enabled: true,
        transport: 'http',
        url: 'https://example.test/mcp',
        env: [],
        headers: [],
      },
      {
        name: 'sse',
        enabled: false,
        transport: 'sse',
        url: 'https://example.test/sse',
        env: [],
        headers: [],
      },
    ];
    expect((await agentTools('codex-acp', repo, servers)).mcp[1]?.skipped).toBeUndefined();
    const tools = await agentTools('codex-acp', repo, servers, { http: false, sse: false });
    expect(tools.mcp.slice(1)).toMatchObject([
      { name: 'http', skipped: true },
      { name: 'sse', disabled: true },
    ]);
    expect(tools.mcp[2]?.skipped).toBeUndefined();
  });
});

describe('memory files stay apart from what they must not replace', () => {
  const claude = () => setEnv('CLAUDE_CONFIG_DIR', path.join(dir, 'claude'));

  it('a new memory never takes the index file, however its name slugs', async () => {
    claude();
    await saveMemory(repo, { type: 'project', name: 'First', description: 'kept', body: 'one' });
    // No latin letters or digits: the slug falls back to "memory", which is MEMORY.md on macOS and Windows.
    const list = await saveMemory(repo, { type: 'project', name: '記憶', description: '', body: 'two' });

    expect(list.memories.map((m) => m.id.toLowerCase())).not.toContain('memory.md');
    const index = readFileSync(path.join(memoryDir(repo), 'MEMORY.md'), 'utf8');
    expect(index.split('\n')[0]).toBe('- [First](first.md) — kept');
    expect(index).toContain('[記憶](');
  });

  it('no client can name the index in another case', async () => {
    const t = await testContext({ dataDir: path.join(dir, 'data') });
    registerKnowledge(t.router, t.ctx, { connectors: async () => [] });
    await expect(t.call('memory.delete', { repoId: 'r', id: 'MEMORY.md' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
    claude();
    await saveMemory(repo, { type: 'project', name: 'Note', description: 'd', body: 'b' });
    const store = memoryDir(repo);
    const index = readFileSync(path.join(store, 'MEMORY.md'), 'utf8');
    // Where names ignore case this is the index; elsewhere it is a memory an older version made.
    const sameFile = existsSync(path.join(store, 'memory.md'));
    if (sameFile)
      await expect(deleteMemory(repo, 'memory.md')).rejects.toMatchObject({ code: 'bad_request' });
    else {
      writeFileSync(path.join(store, 'memory.md'), 'old');
      await deleteMemory(repo, 'memory.md');
      expect(existsSync(path.join(store, 'memory.md'))).toBe(false);
    }
    expect(readFileSync(path.join(store, 'MEMORY.md'), 'utf8')).toBe(index);
  });

  it('refuses to write when the existing AGENTS.md could not be read', async () => {
    claude();
    const [note] = (await saveMemory(repo, { type: 'project', name: 'Note', description: 'd', body: 'b' }))
      .memories;
    const target = path.join(repo, 'AGENTS.md');
    mkdirSync(target);
    await expect(shareMemory(repo, note!.id)).rejects.toMatchObject({ code: 'EISDIR' });
    expect(lstatSync(target).isDirectory()).toBe(true);
    expect(existsSync(`${target}.${process.pid}.tmp`)).toBe(false);
  });

  it('sharing through a linked AGENTS.md writes the linked file and keeps the link', async () => {
    claude();
    const [note] = (await saveMemory(repo, { type: 'project', name: 'Note', description: 'd', body: 'b' }))
      .memories;
    writeFileSync(path.join(repo, 'CLAUDE.md'), '# Rules\n');
    symlinkSync('CLAUDE.md', path.join(repo, 'AGENTS.md'));

    await shareMemory(repo, note!.id);

    expect(lstatSync(path.join(repo, 'AGENTS.md')).isSymbolicLink()).toBe(true);
    expect(readFileSync(path.join(repo, 'CLAUDE.md'), 'utf8')).toContain('- **Note**: d');
  });

  it('sharing through an AGENTS.md whose linked file is missing creates that file', async () => {
    claude();
    const [note] = (await saveMemory(repo, { type: 'project', name: 'Note', description: 'd', body: 'b' }))
      .memories;
    symlinkSync('CLAUDE.md', path.join(repo, 'AGENTS.md'));

    await shareMemory(repo, note!.id);

    expect(lstatSync(path.join(repo, 'AGENTS.md')).isSymbolicLink()).toBe(true);
    expect(readFileSync(path.join(repo, 'CLAUDE.md'), 'utf8')).toContain('- **Note**: d');
  });

  it('refuses to share into an AGENTS.md that links out of the repository', async () => {
    claude();
    const [note] = (await saveMemory(repo, { type: 'project', name: 'Note', description: 'd', body: 'b' }))
      .memories;
    writeFileSync(path.join(dir, 'global.md'), '# Mine\n');
    symlinkSync(path.join(dir, 'global.md'), path.join(repo, 'AGENTS.md'));

    await expect(shareMemory(repo, note!.id)).rejects.toMatchObject({ code: 'forbidden' });
    expect(lstatSync(path.join(repo, 'AGENTS.md')).isSymbolicLink()).toBe(true);
    expect(readFileSync(path.join(dir, 'global.md'), 'utf8')).toBe('# Mine\n');
  });
});
