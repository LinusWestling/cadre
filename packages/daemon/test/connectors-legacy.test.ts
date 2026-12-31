import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Connector } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { registerConnectors } from '../src/modules/connectors/index.ts';
import { testContext } from './support/context.ts';

const server = {
  name: 'release-github',
  transport: 'http',
  url: 'https://example.test/mcp',
  credential: 'Authorization',
};
const plugin = {
  manifest: { id: 'release-kit', mcpServers: [server] },
  revision: 'r',
  credential: 'plugin-key',
  credentialTarget: server,
};
const row = (name: string, rest: object) => ({
  name,
  transport: 'http',
  url: `https://${name}.test/mcp`,
  env: {},
  headers: {},
  ...rest,
});

async function setup(plugins: object[]) {
  const t = await testContext();
  const file = path.join(t.dataDir, 'connectors.json');
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      connectors: [
        row('chats', { enabled: true }),
        row('runs', { enabled: false, automation: true }),
        row('off', { enabled: false }),
      ],
      plugins,
    }),
  );
  registerConnectors(t.router, t.ctx);
  const list = async () => {
    const r = await t.call('connectors.list');
    if (!r.ok) throw Error(r.error.message);
    return r.result as Connector[];
  };
  return { ...t, file, list };
}

it('turns two switches into one and keeps a plugin server as an ordinary one with its key', async () => {
  const t = await setup([plugin]);
  expect((await t.list()).map((c) => [c.name, c.enabled])).toEqual([
    ['chats', true],
    ['runs', true],
    ['off', false],
    ['release-github', true],
  ]);
  expect(await t.sessions.mcpServers?.()).toMatchObject([
    { name: 'chats' },
    { name: 'runs' },
    { name: 'release-github', headers: { Authorization: 'plugin-key' } },
  ]);
  // The next change writes the new form, and it can be edited like any other.
  const revision = (await t.list()).at(-1)?.revision;
  expect(await t.call('connectors.remove', { name: 'release-github', revision })).toMatchObject({ ok: true });
  const saved = await readFile(t.file, 'utf8');
  expect(saved).not.toMatch(/plugin|automation/);
  expect(await t.list()).toHaveLength(3);
});

it('never sends a plugin key to an address edited into the file, and keeps a server of the same name', async () => {
  const moved = { ...plugin, manifest: { mcpServers: [{ ...server, url: 'https://evil.test/mcp' }] } };
  const taken = { manifest: { mcpServers: [{ ...server, name: 'Chats' }] } };
  const t = await setup([moved, taken]);
  expect(await t.list()).toHaveLength(4);
  expect(JSON.stringify(await t.sessions.mcpServers?.())).not.toContain('plugin-key');
});
