import { type InstalledPlugin, pluginManifest, pluginSetup } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { createConnectorActivity, pluginsStore } from './data.ts';
import {
  editorText,
  forkPlugin,
  matchesPlugin,
  matchesReleaseKit,
  parsePlugin,
  pluginChanges,
  pluginTemplate,
  releaseKit,
} from './plugins.ts';

const installed = { manifest: releaseKit, revision: crypto.randomUUID() };
it('ships a valid offline template and an installable catalog entry with separate credentials', () => {
  expect(pluginSetup.safeParse({ manifest: pluginTemplate }).success).toBe(true);
  expect(pluginSetup.safeParse({ manifest: releaseKit }).success).toBe(false);
  expect(pluginSetup.safeParse({ manifest: releaseKit, credential: 'Bearer test' }).success).toBe(true);
  expect(pluginManifest.safeParse({ ...releaseKit, credential: 'secret' }).success).toBe(false);
  expect(parsePlugin(JSON.stringify(releaseKit), pluginTemplate)).toEqual({
    source: 'Manifest',
    manifest: releaseKit,
  });
  expect(parsePlugin('{', pluginTemplate)).toMatch(/syntax/);
  expect(
    parsePlugin(JSON.stringify({ ...releaseKit, token: 'private-value' }), pluginTemplate),
  ).not.toContain('private-value');
});

it('keeps skills out of Integrations search, templates and change descriptions without losing them in an edit', () => {
  expect(matchesPlugin('github kit', releaseKit)).toBe(true);
  const name = releaseKit.skills[0]?.name ?? '';
  expect(matchesPlugin(name, releaseKit)).toBe(false);
  const next = { ...releaseKit, version: '1.0.1' };
  const editor = editorText(next);
  expect(editor).not.toContain(name);
  expect(parsePlugin(editor, releaseKit, installed)).toEqual({
    manifest: next,
    source: 'Manifest',
    installed,
  });
  expect(parsePlugin(JSON.stringify({ ...next, skills: [] }), releaseKit, installed)).toMatchObject({
    manifest: { skills: [] },
  });
  const changes = pluginChanges(releaseKit, {
    ...next,
    skills: [],
    mcpServers: [],
    instructions: 'New text',
    requires: [],
    author: 'Other',
  }).join(' ');
  for (const field of ['MCP server', 'Credential', 'Publisher', 'Requirements', 'Instructions', '1 → 0'])
    expect(changes).toContain(field);
  expect(changes).not.toContain(name);
});

it('pins an update to the original plugin and compares release components numerically', () => {
  const base = { ...releaseKit, version: '1.9.9' };
  const parse = (version: string, id = base.id) =>
    parsePlugin(JSON.stringify({ ...base, version, id }), base, { ...installed, manifest: base });
  expect(parse('1.10.0')).toMatchObject({ manifest: { version: '1.10.0' } });
  for (const invalid of ['1.2.0', '1.9.9', '1.10.0-beta.1', '01.10.0'])
    expect(typeof parse(invalid)).toBe('string');
  expect(parse('2.0.0', 'other')).toMatch(/same plugin ID/);
});

it('keeps a newer plugin event over a delayed snapshot and reloads after a disconnected view closes', async () => {
  let answer!: (list: InstalledPlugin[]) => void;
  const api = new FakeApi().answer(
    'plugins.list',
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  const store = pluginsStore(api);
  const stop = store.subscribe(() => {});
  api.setState('open');
  api.emit('plugins.changed', [installed]);
  answer([]);
  await flush();
  expect(store.getSnapshot().data).toEqual([installed]);
  stop();
  api.setState('offline');
  api.answer('plugins.list', () => []);
  const again = pluginsStore(api);
  const leave = again.subscribe(() => {});
  api.setState('open');
  await flush();
  expect(again.getSnapshot().data).toEqual([]);
  expect(api.callsOf('plugins.save')).toBe(0);
  leave();
});

it('drops an in-flight health check when only the credential revision changes', async () => {
  const c = {
    name: 'release-github',
    revision: 'original',
    enabled: true,
    transport: 'http' as const,
    env: [],
    headers: ['Authorization'],
    plugin: { id: releaseKit.id, revision: installed.revision },
  };
  let reply!: () => void;
  const api = new FakeApi().answer(
    'connectors.test',
    () =>
      new Promise((resolve) => {
        reply = () => resolve({ ok: true, kind: 'ok', message: 'Connected', tools: null });
      }),
  );
  api.setState('open');
  const activity = createConnectorActivity(api);
  activity.observe([c]);
  const check = activity.test(c.name);
  api.emit('connectors.changed', [
    { ...c, revision: 'rotated', plugin: { ...c.plugin, revision: crypto.randomUUID() } },
  ]);
  reply();
  await check;
  expect(activity.checks().has(c.name)).toBe(false);
});

it('checks the entire catalog entry and forks with a fresh server identity', () => {
  expect(matchesReleaseKit(releaseKit)).toBe(true);
  expect(matchesReleaseKit({ ...releaseKit, instructions: 'another source' })).toBe(false);
  const copy = forkPlugin(releaseKit);
  expect(pluginManifest.safeParse(copy).success).toBe(true);
  expect(copy.id).not.toEqual(releaseKit.id);
  expect(copy.author).toBe('Local');
  expect(copy.mcpServers[0]?.name).not.toEqual(releaseKit.mcpServers[0]?.name);
  expect(copy.skills).toEqual(releaseKit.skills);
});
