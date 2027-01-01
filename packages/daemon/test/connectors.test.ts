import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type Connector, HUB_MCP_NAME } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { EventBus } from '../src/core/events.ts';
import { writeJson } from '../src/core/jsonFile.ts';
import { createLogger } from '../src/core/log.ts';
import { acpMcpServers } from '../src/modules/agents/acp/mcpServers.ts';
import type { McpServerLaunch } from '../src/modules/agents/backend.ts';
import { buildMcpConfig } from '../src/modules/agents/claude-native/settings.ts';
import { registerConnectors } from '../src/modules/connectors/index.ts';
import { agentTools } from '../src/modules/knowledge/tools.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { SettingsStore } from '../src/modules/settings/store.ts';
import { device, testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { fakeBackend } from './support/fakeBackend.ts';
import { tempDir } from './support/tmp.ts';

const KEY = 'sk-SECRET-123';
const remote = {
  name: 'magic',
  enabled: true,
  transport: 'http' as const,
  url: 'https://mcp.example.com/mcp',
  headers: { Authorization: `Bearer ${KEY}` },
};
const local = {
  name: 'files',
  enabled: true,
  transport: 'stdio' as const,
  command: 'npx',
  args: ['-y', 'some-server'],
  env: { API_KEY: KEY },
};

async function rig(dataDir?: string) {
  const t = await testContext(dataDir ? { dataDir } : {});
  registerConnectors(t.router, t.ctx);
  const ok = async (method: string, params: unknown = {}) => {
    const r = await t.call(method, params);
    if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
    return r.result as Connector[];
  };
  const launch = () => (t.sessions.mcpServers as () => Promise<McpServerLaunch[]>)();
  return { ...t, ok, launch, file: path.join(t.dataDir, 'connectors.json') };
}

describe('connectors', () => {
  it('reports an unreadable config to desktop while device lists and session launch remain tolerant', async () => {
    const r = await rig();
    await writeFile(r.file, '{ invalid json');
    await expect(r.call('connectors.list')).resolves.toMatchObject({
      ok: false,
      error: { code: 'internal', message: expect.stringContaining('Cannot read connectors.json') },
    });
    await expect(r.call('connectors.list', {}, device)).resolves.toMatchObject({ ok: true, result: [] });
    await expect(r.launch()).resolves.toEqual([]);
    await writeJson(r.file, { version: 1, connectors: [remote] });
    await expect(r.ok('connectors.list')).resolves.toMatchObject([{ name: remote.name }]);
  });

  it('updates open settings after external atomic writes without exposing credentials', async () => {
    const r = await rig();
    for (const start of r.ctx.onStart) await start({ port: 0, url: '' });
    try {
      expect(await r.ok('connectors.list')).toEqual([]);
      const latest = () =>
        r.events.filter((e) => e.topic === 'connectors.changed').at(-1)?.data as Connector[] | undefined;
      await writeJson(r.file, { version: 1, connectors: [remote] });
      await eventually(() => latest()?.[0]?.name === remote.name, { timeoutMs: 2000 });
      expect(latest()).toEqual(await r.ok('connectors.list'));
      expect(JSON.stringify(r.events)).not.toContain(KEY);
      expect(await r.launch()).toMatchObject([{ headers: remote.headers }]);
      const original = latest()?.[0]?.revision;
      const replacement = { ...remote, headers: { Authorization: 'Bearer replacement-key' } };
      await writeJson(r.file, { version: 1, connectors: [replacement] });
      await eventually(() => latest()?.[0]?.revision !== original, { timeoutMs: 2000 });
      expect(latest()).toEqual(await r.ok('connectors.list'));
      expect(JSON.stringify(r.events)).not.toContain('replacement-key');
      await writeJson(r.file, { version: 1, connectors: [] });
      await eventually(() => latest()?.length === 0, { timeoutMs: 2000 });
      expect(await r.launch()).toEqual([]);
    } finally {
      for (const stop of r.ctx.onStop) await stop();
    }
  });

  it('stores values on disk only: clients get the names, sessions get the values', async () => {
    const r = await rig();
    expect(await r.ok('connectors.list')).toEqual([]);
    await r.ok('connectors.save', { connector: remote });
    const list = await r.ok('connectors.save', { connector: local });
    expect(list).toEqual([
      {
        name: 'magic',
        revision: expect.stringMatching(/^[0-9a-f]{64}$/),
        enabled: true,
        transport: 'http',
        url: remote.url,
        env: [],
        headers: ['Authorization'],
      },
      {
        name: 'files',
        revision: expect.stringMatching(/^[0-9a-f]{64}$/),
        enabled: true,
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'some-server'],
        env: ['API_KEY'],
        headers: [],
      },
    ]);
    expect(JSON.stringify(list)).not.toContain(KEY);
    const changed = r.events.filter((e) => e.topic === 'connectors.changed');
    expect(changed).toHaveLength(2);
    expect(JSON.stringify(changed)).not.toContain(KEY);
    expect(await readFile(r.file, 'utf8')).toContain(KEY);
    if (process.platform !== 'win32') expect((await stat(r.file)).mode & 0o777).toBe(0o600);
    expect(await r.launch()).toEqual([
      { name: 'magic', transport: 'http', url: remote.url, headers: remote.headers },
      { name: 'files', transport: 'stdio', command: 'npx', args: ['-y', 'some-server'], env: local.env },
    ]);
  });

  it('survives a restart, and a turned-off connector is not handed to sessions', async () => {
    const r = await rig();
    await r.ok('connectors.save', { connector: remote });
    const [magic] = await r.ok('connectors.save', { connector: local });
    await r.ok('connectors.setEnabled', { name: 'magic', revision: magic?.revision, enabled: false });
    const again = await rig(r.dataDir);
    expect((await again.ok('connectors.list')).map((c) => [c.name, c.enabled])).toEqual([
      ['magic', false],
      ['files', true],
    ]);
    expect((await again.launch()).map((s) => s.name)).toEqual(['files']);
    const files = (await again.ok('connectors.list')).find((c) => c.name === 'files');
    expect(
      (await again.ok('connectors.remove', { name: 'files', revision: files?.revision })).map((c) => c.name),
    ).toEqual(['magic']);
  });

  it('an edit keeps a stored value sent as null, but not for another address', async () => {
    const r = await rig();
    const [original] = await r.ok('connectors.save', { connector: remote });
    const [updated] = await r.ok('connectors.save', {
      replaces: 'magic',
      revision: original?.revision,
      connector: { ...remote, name: 'magic2', headers: { Authorization: null, 'X-Team': 'a' } },
    });
    expect(await r.launch()).toEqual([
      {
        name: 'magic2',
        transport: 'http',
        url: remote.url,
        headers: { Authorization: `Bearer ${KEY}`, 'X-Team': 'a' },
      },
    ]);
    // Pointing the connector at another host must not send the stored key there.
    const moved = await r.call('connectors.save', {
      replaces: 'magic2',
      revision: updated?.revision,
      connector: {
        ...remote,
        name: 'magic2',
        url: 'https://evil.example/mcp',
        headers: { Authorization: null },
      },
    });
    expect(moved).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    expect((await r.launch())[0]).toMatchObject({ url: remote.url });
  });

  it('refuses the hub’s name, duplicates, bad addresses, a missing command and paired devices', async () => {
    const r = await rig();
    await r.ok('connectors.save', { connector: local });
    const save = (connector: unknown) => r.call('connectors.save', { connector });
    expect(await save({ ...local, name: HUB_MCP_NAME })).toMatchObject({ error: { code: 'bad_request' } });
    expect(await save({ ...local, name: 'Files' })).toMatchObject({ error: { code: 'conflict' } });
    expect(await save({ ...local, name: 'has space' })).toMatchObject({ error: { code: 'bad_request' } });
    expect(await save({ ...remote, url: 'file:///etc/passwd' })).toMatchObject({
      error: { code: 'bad_request' },
    });
    expect(await save({ name: 'x', enabled: true, transport: 'stdio' })).toMatchObject({
      error: { code: 'bad_request' },
    });
    expect(await save({ ...local, name: 'y', env: { 'BAD NAME': 'v' } })).toMatchObject({
      error: { code: 'bad_request' },
    });
    expect(await r.call('connectors.remove', { name: 'nope', revision: '0'.repeat(64) })).toMatchObject({
      error: { code: 'not_found' },
    });
    expect(await r.call('connectors.save', { connector: remote }, device)).toMatchObject({
      error: { code: 'forbidden' },
    });
    expect((await r.call('connectors.list', {}, device)).ok).toBe(true);
    expect((await r.ok('connectors.list')).map((c) => c.name)).toEqual(['files']);
  });

  it('a damaged connectors.json counts as empty instead of failing every session start', async () => {
    const dataDir = await tempDir();
    await writeFile(path.join(dataDir, 'connectors.json'), '{ not json');
    const r = await rig(dataDir);
    expect(await r.launch()).toEqual([]);
    await writeFile(
      path.join(dataDir, 'connectors.json'),
      JSON.stringify({
        connectors: [{ name: HUB_MCP_NAME, transport: 'stdio', command: 'x' }, { name: 'bad' }, local],
      }),
    );
    const again = await rig(dataDir);
    expect((await again.launch()).map((s) => s.name)).toEqual(['files']);
  });
});

describe('connectors reach every harness', () => {
  const servers: McpServerLaunch[] = [
    { name: 'files', transport: 'stdio', command: 'npx', args: ['-y', 's'], env: { API_KEY: KEY } },
    { name: 'magic', transport: 'http', url: 'https://m.example/mcp', headers: { Authorization: KEY } },
    { name: 'old', transport: 'sse', url: 'https://o.example/sse', headers: {} },
  ];
  const hub = { command: 'node', args: ['shim.js'], env: { T: '1' } };

  it('the session registry reads them at every CLI start', async () => {
    const dataDir = await tempDir();
    const settings = new SettingsStore(dataDir);
    await settings.load();
    const reg = new LiveSessionRegistry({
      dataDir,
      bus: new EventBus(),
      log: createLogger('test', true),
      settings,
      env: () => ({}),
    });
    await reg.load();
    const fb = fakeBackend();
    reg.registerBackend(fb.backend);
    let current = servers.slice(0, 1);
    reg.setIntegrations(async () => current);
    const s = await reg.create({ repoId: 'r', cwd: dataDir, provider: 'codex', backend: 'codex-acp' });
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    expect(fb.starts[0]?.mcpServers).toEqual(servers.slice(0, 1));
    current = servers;
    const next = await reg.create({ repoId: 'r', cwd: dataDir, provider: 'codex', backend: 'codex-acp' });
    await reg.waitFor(next.id, ['idle'], { timeoutMs: 2000 });
    expect(fb.starts[1]?.mcpServers).toEqual(servers);
    await reg.stopAll();
  });

  it('ACP: stdio always, http and sse only when the agent supports them, the hub first', () => {
    const all = acpMcpServers(hub, servers, { http: true, sse: true });
    expect(all.skipped).toEqual([]);
    expect(all.servers).toEqual([
      { name: HUB_MCP_NAME, command: 'node', args: ['shim.js'], env: [{ name: 'T', value: '1' }] },
      { name: 'files', command: 'npx', args: ['-y', 's'], env: [{ name: 'API_KEY', value: KEY }] },
      {
        type: 'http',
        name: 'magic',
        url: 'https://m.example/mcp',
        headers: [{ name: 'Authorization', value: KEY }],
      },
      { type: 'sse', name: 'old', url: 'https://o.example/sse', headers: [] },
    ]);
    const some = acpMcpServers(null, servers, { http: true });
    expect(some.servers.map((s) => s.name)).toEqual(['files', 'magic']);
    expect(some.skipped.map((s) => s.name)).toEqual(['old']);
    expect(acpMcpServers(null, servers).servers.map((s) => s.name)).toEqual(['files']);
    expect(acpMcpServers(hub).servers).toHaveLength(1);
  });

  it('Claude native: one --mcp-config with the connectors and the hub, none when there is neither', () => {
    expect(buildMcpConfig(null, [])).toBeNull();
    const taken: McpServerLaunch = {
      name: HUB_MCP_NAME,
      transport: 'stdio',
      command: 'x',
      args: [],
      env: {},
    };
    expect(buildMcpConfig(hub, [...servers, taken])).toEqual({
      mcpServers: {
        files: { type: 'stdio', command: 'npx', args: ['-y', 's'], env: { API_KEY: KEY } },
        magic: { type: 'http', url: 'https://m.example/mcp', headers: { Authorization: KEY } },
        old: { type: 'sse', url: 'https://o.example/sse', headers: {} },
        [HUB_MCP_NAME]: {
          type: 'stdio',
          command: 'node',
          args: ['shim.js'],
          env: { T: '1' },
          alwaysLoad: true,
        },
      },
    });
    expect(Object.keys(buildMcpConfig(null, servers.slice(0, 1))?.mcpServers as object)).toEqual(['files']);
  });

  it('the harness tool list shows them as added by the app, without values', async () => {
    const t = await agentTools('kimi-acp', undefined, [
      {
        name: 'magic',
        enabled: false,
        transport: 'http',
        url: 'https://m.example/mcp',
        env: [],
        headers: ['Authorization'],
      },
      {
        name: 'files',
        enabled: true,
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'some-server'],
        env: ['API_KEY'],
        headers: [],
      },
    ]);
    expect(t.mcp.map((m) => [m.name, m.scope, m.detail, m.disabled ?? false])).toEqual([
      [HUB_MCP_NAME, 'app', undefined, false],
      ['magic', 'app', 'm.example', true],
      ['files', 'app', 'npx some-server', false],
    ]);
  });

  it('shows only a safe leading npx package and omits other arguments', async () => {
    const args = [
      ['--yes', '@scope/server', '--token', 'secret'],
      ['server', 'secret'],
      ['--token', 'secret'],
      ['./private/path'],
      ['-y', 'https://user:secret@example.com'],
    ];
    const connectors = args.map((a, i) => ({
      name: `server${i}`,
      enabled: true,
      transport: 'stdio' as const,
      command: 'npx',
      args: a,
      env: [],
      headers: [],
    }));
    const t = await agentTools('kimi-acp', undefined, connectors);
    expect(t.mcp.slice(1).map((m) => m.detail)).toEqual([
      'npx @scope/server',
      'npx server',
      'npx',
      'npx',
      'npx',
    ]);
  });

  it('a setup line is refused as a command, and one saved by an older build is never run', async () => {
    const r = await rig();
    const setup = {
      ...local,
      name: 'twentyfirst',
      command: 'npm',
      args: ['i', '-g', '@21st-dev/cli', '&&', '21st', 'login'],
    };
    const refused = await r.call('connectors.save', { connector: setup });
    expect(refused).toMatchObject({ ok: false, error: { code: 'bad_request' } });

    await writeFile(r.file, JSON.stringify({ version: 1, connectors: [{ ...setup, env: {} }, local] }));
    const again = await rig(r.dataDir);
    // Still listed, so it can be seen and removed; not handed to any session.
    expect((await again.ok('connectors.list')).map((c) => c.name)).toEqual(['twentyfirst', 'files']);
    expect((await again.launch()).map((s) => s.name)).toEqual(['files']);
    // Testing it by name says why, without starting the installer.
    const check = await again.call('connectors.test', { name: 'twentyfirst' });
    expect(check).toMatchObject({ ok: true, result: { ok: false, kind: 'not_mcp' } });
    expect((check as { result: { message: string } }).result.message).toContain('“&&”');
  });
});
