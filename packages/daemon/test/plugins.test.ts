import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type Connector, DESKTOP_ONLY_TOPICS, type InstalledPlugin } from '@aieditor/shared';
import { expect, it, vi } from 'vitest';
import { acpMcpServers } from '../src/modules/agents/acp/mcpServers.ts';
import { connectorFile } from '../src/modules/connectors/file.ts';
import { registerConnectors } from '../src/modules/connectors/index.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { device, testContext } from './support/context.ts';
import { fakeBackend } from './support/fakeBackend.ts';

const server = {
  name: 'Docs',
  transport: 'http',
  url: 'https://docs.example/mcp',
  credential: 'Authorization',
};
const manifest = {
  schemaVersion: 1,
  id: 'help-kit',
  name: 'Help kit',
  version: '1.0.0',
  author: 'Team',
  description: 'Draft a help page',
  requires: ['A docs account'],
  instructions: 'Prefer concise examples.',
  skills: [{ name: 'draft', description: 'Write documentation', instructions: 'Check the index first.' }],
  mcpServers: [server],
};
const credential = 'Bearer private-token';
const manual = { name: 'docs', transport: 'http' as const, enabled: true, url: 'https://other.example/mcp' };
async function rig(dataDir?: string) {
  const t = await testContext({ dataDir });
  registerConnectors(t.router, t.ctx);
  const list = async () => {
    const reply = await t.call('plugins.list');
    if (!reply.ok) throw new Error(reply.error.message);
    return reply.result as InstalledPlugin[];
  };
  return { ...t, list };
}
it('commits the package atomically and keeps credential values out of events, lists and device RPCs', async () => {
  const t = await rig();
  expect(await t.call('plugins.save', { manifest, credential })).toMatchObject({ ok: true });
  const again = await rig(t.dataDir);
  expect(await again.list()).toMatchObject([{ manifest }]);
  expect(JSON.stringify([await again.list(), await again.call('connectors.list'), t.events])).not.toContain(
    credential,
  );
  expect(DESKTOP_ONLY_TOPICS.has('plugins.changed')).toBe(true);
  for (const name of ['list', 'save', 'test', 'remove'])
    expect(await t.call(`plugins.${name}`, {}, device)).toMatchObject({ error: { code: 'forbidden' } });
});

it('rejects executable setup, unsafe paths, inline credentials, duplicate skills and noncanonical URLs', async () => {
  const t = await rig();
  for (const unsafe of [
    { id: '../help' },
    { schemaVersion: 2 },
    { version: '1.0' },
    { skills: [{ ...manifest.skills[0], name: '../index' }] },
    { skills: [...manifest.skills, ...manifest.skills] },
    { command: 'setup.sh' },
    { mcpServers: [{ ...server, headers: { Authorization: credential } }] },
    { mcpServers: [{ name: 'bad', transport: 'stdio', command: 'npx' }] },
    ...[
      'https://user:pass@example.com',
      'https://docs.example/mcp?token=abc',
      'http://docs.example/mcp',
      'file:///tmp/x',
      'https://docs.example/../secret',
      `https://docs.example/\${ENV}`,
    ].map((url) => ({ mcpServers: [{ ...server, url }] })),
  ])
    expect(await t.call('plugins.save', { manifest: { ...manifest, ...unsafe }, credential })).toMatchObject({
      error: { code: 'bad_request' },
    });
  expect(await t.list()).toEqual([]);
});

it('blocks collisions and manual writes, even through the shared CLI writer and a draft test', async () => {
  const t = await rig();
  const file = connectorFile(t.dataDir);
  await file.save({ connector: manual });
  const setup = { manifest, credential };
  expect(await t.call('plugins.save', setup)).toMatchObject({ error: { code: 'conflict' } });
  await file.remove({ name: 'docs' });
  expect(await t.call('plugins.save', setup)).toMatchObject({ ok: true });
  await expect(file.save({ connector: manual })).rejects.toMatchObject({ code: 'conflict' });
  await expect(file.remove({ name: 'Docs' })).rejects.toMatchObject({ code: 'conflict' });
  await expect(file.setEnabled({ name: 'Docs', enabled: false })).rejects.toMatchObject({ code: 'conflict' });
  const listed = await t.call('connectors.list');
  if (!listed.ok) throw new Error(listed.error.message);
  const revision = (listed.result as Connector[]).find((c) => c.name === 'Docs')?.revision;
  const edit = {
    connector: { ...manual, url: server.url, headers: { Authorization: null } },
    replaces: 'Docs',
    revision,
  };
  for (const action of ['save', 'test'])
    expect(await t.call(`connectors.${action}`, edit)).toMatchObject({ error: { code: 'conflict' } });
  await file.save({ connector: { ...manual, name: 'Other' } });
  expect(await t.list()).toMatchObject([{ manifest }]);
});

it('checks the reviewed revision under the lock and never borrows a credential for a new target', async () => {
  const t = await rig();
  await t.call('plugins.save', { manifest, credential });
  const revision = (await t.list())[0]?.revision;
  const newer = {
    ...manifest,
    version: '1.10.0',
    mcpServers: [{ ...server, url: 'https://new.example/mcp' }],
  };
  const change = { manifest: newer, revision };
  for (const action of ['save', 'test'])
    expect(await t.call(`plugins.${action}`, change)).toMatchObject({ error: { code: 'bad_request' } });
  expect(
    await t.call('plugins.save', { ...change, credential, manifest: { ...newer, version: '1.0.0' } }),
  ).toMatchObject({ error: { code: 'conflict' } });
  const both = await Promise.all(
    ['one', 'two'].map((credential) => t.call('plugins.save', { ...change, credential })),
  );
  expect(both.map((r) => r.ok)).toEqual([true, false]);
  expect(await t.sessions.mcpServers?.()).toMatchObject([
    { url: newer.mcpServers[0]?.url, headers: { Authorization: 'one' } },
  ]);
  const remove = { id: manifest.id, revision };
  expect(await t.call('plugins.remove', remove)).toMatchObject({ error: { code: 'conflict' } });
  const current = (await t.list())[0]?.revision;
  expect(
    await t.call('plugins.save', { manifest: newer, credential: 'rotated', revision: current }),
  ).toMatchObject({ ok: true });
  expect(await t.call('plugins.remove', { ...remove, revision: current })).toMatchObject({
    error: { code: 'conflict' },
  });
  expect(
    await t.call('plugins.remove', { ...remove, revision: (await t.list())[0]?.revision }),
  ).toMatchObject({ ok: true });
  expect(await t.sessions.mcpServers?.()).toEqual([]);
  expect(await t.list()).toEqual([]);
  expect(await readFile(path.join(t.dataDir, 'connectors.json'), 'utf8')).not.toContain('rotated');
  await t.call('plugins.save', { manifest, credential });
  expect(await t.call('plugins.remove', remove)).toMatchObject({ error: { code: 'conflict' } });
});

it('tests exactly the reviewed target without redirects, persisting, or reflecting the credential', async () => {
  const t = await rig();
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(credential, { status: 401 }))
    .mockImplementation(async () =>
      Response.json({ result: { serverInfo: { name: credential }, tools: [{ name: credential }] } }),
    );
  try {
    const reply = await t.call('plugins.test', { manifest, credential });
    expect(reply).toMatchObject({ result: { kind: 'refused' } });
    expect(fetch).toHaveBeenCalledWith(
      server.url,
      expect.objectContaining({
        redirect: 'error',
        headers: expect.objectContaining({ Authorization: credential }),
      }),
    );
    expect(await t.list()).toEqual([]);
    await t.call('plugins.save', { manifest, credential });
    const check = await t.call('connectors.test', { name: 'Docs' });
    expect(check).toMatchObject({ result: { ok: true } });
    expect(JSON.stringify([reply, check])).not.toContain(credential);
  } finally {
    fetch.mockRestore();
  }
});

async function launchRig() {
  const t = await testContext();
  const reg = new LiveSessionRegistry({
    dataDir: t.dataDir,
    bus: t.bus,
    log: t.ctx.log,
    settings: t.settings,
    env: () => ({}),
  });
  await reg.load();
  const fb = fakeBackend();
  reg.registerBackend(fb.backend);
  registerConnectors(t.router, { ...t.ctx, sessions: reg });
  return { t, reg, fb };
}

it('keeps an empty scope through child sessions and handoff even with a bundled server installed', async () => {
  const { t, reg, fb } = await launchRig();
  try {
    expect(await t.call('plugins.save', { manifest, credential })).toMatchObject({ ok: true });
    const base = { repoId: 'r', cwd: t.dataDir, provider: 'codex', backend: 'codex-acp' } as const;
    const connectorScope = { automation: true, names: [] };
    const parent = await reg.create({ ...base, connectorScope });
    await reg.waitFor(parent.id, ['idle'], { timeoutMs: 2000 });
    const child = fb.lives[0]?.sink.subSession('native', 'Helper');
    expect(child && reg.get(child)?.connectorScope).toEqual(connectorScope);
    for (const link of [{ parentId: parent.id }, { handoffFromId: parent.id }]) {
      const session = await reg.create({ ...base, ...link });
      await reg.waitFor(session.id, ['idle'], { timeoutMs: 2000 });
      expect(session.connectorScope).toEqual(connectorScope);
    }
    expect(fb.starts.map((s) => s.mcpServers)).toEqual([[], [], []]);
    const denied = await reg.create({ ...base, connectorScope: { automation: true, names: [server.name] } });
    await reg.waitFor(denied.id, ['error'], { timeoutMs: 2000 });
    expect(fb.starts).toHaveLength(3);
  } finally {
    await reg.stopAll();
  }
});

it('takes a single launch snapshot, skips unsupported servers and keeps guidance through a cancelled send', async () => {
  const { t, reg, fb } = await launchRig();
  const start = async () => {
    const s = await reg.create({ repoId: 'r', cwd: t.dataDir, provider: 'codex', backend: 'codex-acp' });
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    return s.id;
  };
  try {
    await t.call('plugins.save', { manifest, credential });
    const id = await start();
    const servers = fb.starts[0]?.mcpServers;
    expect(acpMcpServers(null, servers).servers).toEqual([]);
    expect(acpMcpServers(null, servers, { http: true }).servers).toMatchObject([
      { url: server.url, headers: [{ name: 'Authorization', value: credential }] },
    ]);
    const list = await t.call('plugins.list');
    if (!list.ok) throw new Error(list.error.message);
    await t.call('plugins.remove', {
      id: manifest.id,
      revision: (list.result as InstalledPlugin[])[0]?.revision,
    });
    const live = fb.lives[0];
    if (!live) throw new Error('No fake backend');
    await reg.prompt(id, '/help', 'desktop');
    expect(live.prompts[0]?.text).toBe('/help');
    live.reply = async () => {
      throw Object.assign(new Error('cancelled'), { cancelled: true });
    };
    await reg.prompt(id, 'cancel', 'desktop');
    live.reply = undefined;
    await reg.prompt(id, 'draft', 'desktop');
    expect(live.prompts[2]?.text).toContain(manifest.instructions);
    expect(live.prompts[2]?.text).toContain('Check the index first.');
    expect(live.prompts[2]?.text).not.toContain(credential);
    expect(JSON.stringify(reg.items(id))).not.toContain(manifest.instructions);
    await reg.prompt(id, 'again', 'desktop');
    expect(live.prompts[3]?.text).toBe('again');
    await reg.prompt(await start(), 'after removal', 'desktop');
    expect(fb.starts[1]?.mcpServers).toEqual([]);
    expect(fb.lives[1]?.prompts[0]?.text).toBe('after removal');

    // A task can be the first message a new CLI sees. Keep the hub envelope and retry attribution.
    await t.call('plugins.save', { manifest, credential });
    const taskId = await start();
    const target = fb.lives[2];
    if (!target) throw new Error('Missing fake backend');
    const deliver = vi.spyOn(target, 'deliverHubMessage').mockRejectedValueOnce(new Error('interrupted'));
    const task = {
      fromSessionId: id,
      toSessionId: taskId,
      direction: 'task' as const,
      text: 'Draft documentation',
    };
    await reg.deliverHubMessage(task);
    await reg.deliverHubMessage(task);
    expect(deliver.mock.calls[1]?.[0]).toContain(manifest.instructions);
    expect(deliver.mock.calls[1]?.[0]).toContain('Your task, from session');
    await reg.prompt(taskId, 'Follow up', 'desktop');
    expect(target.prompts[0]?.text).toBe('Follow up');
  } finally {
    await reg.stopAll();
  }
});

it('does not restart unrelated health checks for guidance-only changes', async () => {
  const t = await rig();
  await t.call('connectors.save', { connector: manual });
  const pkg = { ...manifest, mcpServers: [] };
  expect(await t.call('plugins.save', { manifest: pkg })).toMatchObject({ ok: true });
  const revision = (await t.list())[0]?.revision;
  expect(await t.call('plugins.save', { manifest: { ...pkg, version: '1.0.1' }, revision })).toMatchObject({
    ok: true,
  });
  expect(t.events.filter((e) => e.topic === 'connectors.changed')).toHaveLength(1);
  expect(await t.sessions.mcpServers?.()).toMatchObject([{ name: 'docs' }]);
});

it('will not launch a stored credential after an out-of-band endpoint edit or overwrite the damaged file', async () => {
  const t = await rig();
  await t.call('plugins.save', { manifest, credential });
  const file = path.join(t.dataDir, 'connectors.json');
  const moved = (await readFile(file, 'utf8')).replace(server.url, 'https://different.example/mcp');
  await writeFile(file, moved);
  expect(await t.sessions.mcpServers?.()).toEqual([]);
  expect(await t.call('connectors.save', { connector: manual })).toMatchObject({
    error: { code: 'conflict' },
  });
  expect(await readFile(file, 'utf8')).toBe(moved);
});

it('rejects a plugin endpoint added after import review and keeps it when a reviewed copy is saved', async () => {
  const t = await rig();
  const file = connectorFile(t.dataDir);
  expect(await t.call('plugins.save', { manifest, credential })).toMatchObject({ ok: true });
  const connector = { ...manual, name: 'docs-copy', url: 'https://DOCS.example/MCP/' };
  const draft = { connector, reviewedEndpoints: [] };
  for (const action of ['save', 'test'])
    expect(await t.call(`connectors.${action}`, draft)).toMatchObject({ error: { code: 'conflict' } });
  expect((await file.load()).map((c) => c.name)).toEqual(['Docs']);
  expect(await t.call('connectors.save', { ...draft, reviewedEndpoints: ['Docs'] })).toMatchObject({
    ok: true,
  });
  expect(await t.list()).toMatchObject([{ manifest }]);
  expect((await file.load()).map((c) => c.name)).toEqual(['docs-copy', 'Docs']);
  expect(await t.call('connectors.list', {}, device)).toMatchObject({
    result: [
      { name: 'docs-copy', env: [], headers: [] },
      { name: 'Docs', plugin: { id: 'help-kit' }, env: [], headers: [] },
    ],
  });
  const phone = JSON.stringify(await t.call('connectors.list', {}, device));
  expect(phone).not.toMatch(/docs\.example|DOCS\.example|Authorization/);
});

it('keeps reviewed grants across plugin changes and restricts both chat and automation launches', async () => {
  const t = await rig();
  const name = 'metrics';
  const connector = { ...manual, name, headers: { Authorization: 'private' } };
  const saved = await t.call('connectors.save', { connector });
  if (!saved.ok) throw Error(saved.error.message);
  const original = (saved.result as Connector[])[0]?.revision;
  const toggle = { name, enabled: true, automation: true };
  expect(await t.call('connectors.setEnabled', toggle)).toMatchObject({ error: { code: 'bad_request' } });
  const granted = await t.call('connectors.setEnabled', { ...toggle, revision: original });
  if (!granted.ok) throw Error(granted.error.message);
  const revision = (granted.result as Connector[])[0]?.revision;
  expect(revision).not.toBe(original);
  expect(await t.call('connectors.list')).toMatchObject({ result: granted.result });
  expect(
    await t.call('connectors.setEnabled', { ...toggle, enabled: false, revision: original }),
  ).toMatchObject({ error: { code: 'conflict' } });
  expect(await t.call('connectors.save', { connector, replaces: name, revision: original })).toMatchObject({
    error: { code: 'conflict' },
  });

  expect(await t.call('plugins.save', { manifest, credential })).toMatchObject({ ok: true });
  const listed = await t.call('connectors.list');
  if (!listed.ok) throw Error(listed.error.message);
  const [entry, bundled] = listed.result as Connector[];
  expect(entry).toMatchObject({ name, revision, automation: true });
  expect(
    await t.call('connectors.setEnabled', { ...toggle, name: server.name, revision: bundled?.revision }),
  ).toMatchObject({ error: { code: 'conflict' } });
  const launch = t.sessions.mcpServers!;
  expect(await launch()).toMatchObject([{ name }, { name: server.name }]);
  for (const automation of [true, false]) {
    expect(await launch({ automation, names: [] })).toEqual([]);
    expect(await launch({ automation, names: [name] })).toMatchObject([{ name }]);
  }
  expect(await launch({ automation: false, names: [server.name] })).toMatchObject([{ name: server.name }]);
  await expect(launch({ automation: true, names: [name, server.name] })).rejects.toThrow('unavailable');
  expect(
    await t.call('plugins.remove', { id: manifest.id, revision: bundled?.plugin?.revision }),
  ).toMatchObject({ ok: true });
  expect(await t.call('connectors.list')).toMatchObject({ result: granted.result });

  const edit = await t.call('connectors.save', {
    connector: { ...connector, enabled: false, headers: { Authorization: null } },
    replaces: name,
    revision,
  });
  if (!edit.ok) throw Error(edit.error.message);
  expect(await t.call('connectors.list')).toMatchObject({ result: edit.result });
  expect(await launch()).toEqual([]);
  expect(await launch({ automation: true, names: [name] })).toMatchObject([{ name }]);
  const next = (edit.result as Connector[])[0]?.revision;
  expect(
    await t.call('connectors.save', {
      connector: { ...connector, headers: { Authorization: 'rotated' } },
      replaces: name,
      revision: next,
    }),
  ).toMatchObject({ ok: true });
  await expect(launch({ automation: true, names: [name] })).rejects.toThrow('unavailable');
});
