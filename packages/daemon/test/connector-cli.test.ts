import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type Connector, envVar } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { connectorFile } from '../src/modules/connectors/file.ts';
import { registerConnectors } from '../src/modules/connectors/index.ts';
import { testContext } from './support/context.ts';
import { tempDir } from './support/tmp.ts';

const cli = path.resolve(import.meta.dirname, '../src/modules/connectors/cli.ts');
const key = 'private-test-token';
const remote = {
  name: 'team',
  enabled: true,
  transport: 'http',
  url: 'https://tools.example/mcp',
  headers: { Authorization: `Bearer ${key}` },
};
const local = {
  name: 'local',
  enabled: true,
  transport: 'stdio' as const,
  command: 'server',
  env: { API_KEY: key },
};

async function run(dir: string, args: string[], input = '', success = true) {
  const result = await new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => {
    const child = execFile(
      process.execPath,
      ['--conditions=development', cli, ...args],
      { env: { ...process.env, [envVar('DATA_DIR')]: dir }, timeout: 10000 },
      (error, stdout, stderr) => resolve({ ok: !error, stdout, stderr }),
    );
    child.stdin?.end(input);
  });
  expect(result.stdout + result.stderr).not.toContain(key);
  expect(result.ok, result.stderr).toBe(success);
  return result;
}

it('shares desktop changes with new launches and keeps secrets off the terminal', async () => {
  const t = await testContext();
  registerConnectors(t.router, t.ctx);
  const launch = t.sessions.mcpServers;
  if (!launch) throw new Error('Missing connector reader');
  expect(await launch()).toEqual([]);
  await run(t.dataDir, ['add'], JSON.stringify(remote));
  expect(await launch()).toEqual([
    { name: 'team', transport: 'http', url: remote.url, headers: remote.headers },
  ]);
  const file = path.join(t.dataDir, 'connectors.json');
  if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect((await t.call('connectors.save', { connector: local })).ok).toBe(true);
  expect(JSON.parse((await run(t.dataDir, ['list'])).stdout)).toEqual([
    { name: 'team', transport: 'http', enabled: true, headers: ['Authorization'], env: [] },
    { name: 'local', transport: 'stdio', enabled: true, env: ['API_KEY'], headers: [] },
  ]);
  const edit = { ...remote, name: 'renamed', headers: { Authorization: null } };
  await run(t.dataDir, ['replace', 'team'], JSON.stringify(edit));
  await run(t.dataDir, ['disable', 'local']);
  expect(await launch()).toMatchObject([{ name: 'renamed', headers: remote.headers }]);
  await run(t.dataDir, ['enable', 'local']);
  await run(t.dataDir, ['remove', 'renamed']);
  expect(await launch()).toMatchObject([{ name: 'local', env: local.env }]);
});

it('rejects invalid input, duplicates and retargeted credentials without changing the file', async () => {
  const dir = await tempDir();
  const file = path.join(dir, 'connectors.json');
  await run(dir, ['add'], JSON.stringify(remote));
  const before = await readFile(file, 'utf8');
  await run(dir, ['add'], `{"oops":${key}}`, false);
  await run(dir, ['add'], JSON.stringify({ ...local, enabled: 'yes' }), false);
  await run(dir, ['add'], JSON.stringify({ ...local, command: 'npm', args: ['install', 'server'] }), false);
  await run(dir, ['add'], JSON.stringify(remote), false);
  await run(
    dir,
    ['replace', 'team'],
    JSON.stringify({ ...remote, url: 'https://other.example', headers: { Authorization: null } }),
    false,
  );
  expect(await readFile(file, 'utf8')).toBe(before);
});

it('leaves unreadable and incompatible stores untouched', async () => {
  const dir = await tempDir();
  const file = path.join(dir, 'connectors.json');
  for (const raw of [
    `{"token":${key}}`,
    JSON.stringify({ version: 1, connectors: [{ bad: key }] }),
    JSON.stringify({ version: 2, connectors: [] }),
  ]) {
    await writeFile(file, raw);
    await run(dir, ['add'], JSON.stringify(remote), false);
    expect(await readFile(file, 'utf8')).toBe(raw);
  }
});

it('serializes competing read-modify-write operations across independent writers', async () => {
  const dir = await tempDir();
  await Promise.all([
    run(dir, ['add'], JSON.stringify(remote)),
    run(dir, ['add'], JSON.stringify(local)),
    ...['a', 'b', 'c'].map((name) => connectorFile(dir).save({ connector: { ...local, name } })),
  ]);
  const rows = await connectorFile(dir).read();
  expect(rows.map((c) => c.name).sort()).toEqual(['a', 'b', 'c', 'local', 'team']);
  expect(rows.find((c) => c.name === 'team')?.headers).toEqual(remote.headers);
});

it('publishes while locked and reports a committed save even if cleanup fails', async () => {
  const dir = await tempDir();
  const warnings: string[] = [];
  const file = connectorFile(
    dir,
    (list) => {
      expect(list.map((c) => c.name)).toEqual(['local']);
      // A nonempty lock directory cannot be removed by rmdir.
      writeFileSync(path.join(dir, 'connectors.json.lock', 'busy'), '');
    },
    (message) => warnings.push(message),
  );
  expect(await file.save({ connector: local })).toMatchObject([{ name: 'local' }]);
  expect(await file.read()).toMatchObject([{ name: 'local' }]);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain('connectors.json.lock');
});

it.each(['credential-only', 'identical'])(
  'protects a %s CLI replacement from stale desktop tests, edits and removals',
  async (kind) => {
    const t = await testContext();
    registerConnectors(t.router, t.ctx);
    await run(t.dataDir, ['add'], JSON.stringify(local));
    const listed = await t.call('connectors.list');
    if (!listed.ok) throw new Error(listed.error.message);
    const revision = (listed.result as Connector[])[0]?.revision;
    expect(revision).toMatch(/^[0-9a-f]{64}$/);
    // An old form must never resolve null against a new entry.
    const replacement = kind === 'identical' ? local : { ...local, env: { API_KEY: 'replacement-key' } };
    await run(t.dataDir, ['replace', local.name], JSON.stringify(replacement));
    const edit = { replaces: local.name, revision, connector: { ...local, env: { API_KEY: null } } };
    for (const [method, params] of [
      ['connectors.test', edit],
      ['connectors.save', edit],
      ['connectors.remove', { name: local.name, revision }],
    ] as const) {
      expect(await t.call(method, params)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    }
    expect(await t.sessions.mcpServers?.()).toMatchObject([{ env: replacement.env }]);
  },
);
