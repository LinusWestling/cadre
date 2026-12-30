import type { Connector, ConnectorCheck, ConnectorProposal } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { automationStore } from '../automations/data.ts';
import { connectorProposalsStore, connectorsStore, connectorWrite, createConnectorActivity } from './data.ts';
import { EMPTY_DRAFT } from './logic.ts';

it('restores pending reviews on reconnect without automatically saving or testing', async () => {
  const p: ConnectorProposal = {
    id: 'a',
    sessionId: 's',
    name: 'docs',
    transport: 'http',
    url: 'https://example.org',
  };
  const api = new FakeApi().answer('connectors.proposals', () => [p]);
  const store = connectorProposalsStore(api);
  const stop = store.subscribe(() => {});
  api.setState('open');
  await flush();
  expect(store.getSnapshot().data).toEqual([p]);
  api.emit('connectors.proposals', []);
  expect(store.getSnapshot().data).toEqual([]);
  api.setState('offline');
  api.setState('open');
  await flush();
  expect(store.getSnapshot().data).toEqual([p]);
  expect(api.callsOf('connectors.respond')).toBe(0);
  expect(api.callsOf('connectors.test')).toBe(0);
  stop();
});

const ok: ConnectorCheck = { ok: true, kind: 'ok', message: 'Connected', tools: ['search'] };
const docs: Connector = {
  name: 'docs',
  revision: 'original',
  enabled: true,
  transport: 'http',
  url: 'https://example.test/mcp',
  env: [],
  headers: [],
};

it('deduplicates running probes and drops stale results after config changes or reconnect', async () => {
  const replies: ((value: ConnectorCheck) => void)[] = [];
  const api = new FakeApi().answer('connectors.test', () => new Promise((resolve) => replies.push(resolve)));
  api.setState('open');
  const activity = createConnectorActivity(api);
  activity.observe([docs]);
  const original = activity.test('docs');
  expect(activity.test('docs')).toBe(original);
  expect(activity.checks().get('docs')).toBe('testing');

  api.emit('connectors.changed', [{ ...docs, url: 'https://new.example.test/mcp', revision: 'updated' }]);
  const updated = activity.test('docs');
  replies[0]?.(ok);
  await original;
  expect(activity.checks().get('docs')).toBe('testing');

  api.setState('offline');
  api.setState('open');
  replies[1]?.(ok);
  await updated;
  expect(activity.checks().has('docs')).toBe(false);
});

it('keeps current checks for unrelated changes and drops a healthy result after a credential-only revision change', async () => {
  const api = new FakeApi().answer('connectors.test', () => ok);
  api.setState('open');
  const activity = createConnectorActivity(api);
  activity.observe([docs]);
  await activity.test(docs.name);
  const another = { ...docs, name: 'another' };
  api.emit('connectors.changed', [docs, another]);
  expect(activity.checks().get(docs.name)).toBe(ok);
  api.emit('connectors.changed', [{ ...docs, revision: 'new-key' }, another]);
  expect(activity.checks().has(docs.name)).toBe(false);
});

it('publishes a receipt only after a successful save, supports retry, and drops receipts for deleted chats', async () => {
  const setup = {
    draft: { ...EMPTY_DRAFT, name: 'docs', transport: 'http' as const, url: docs.url ?? '' },
    check: { ...ok, server: 'secret', tools: ['secret'], hint: 'secret', message: 'secret' },
  };
  const api = new FakeApi().answer('connectors.respond', () => {
    throw new Error('Try again');
  });
  api.setState('open');
  const activity = createConnectorActivity(api);
  await expect(activity.respond('chat', 'proposal', setup)).rejects.toThrow('Try again');
  expect(activity.receipt('chat')).toBeUndefined();
  let confirm: (reply: Connector) => void = () => {};
  api.answer(
    'connectors.respond',
    () =>
      new Promise((resolve) => {
        confirm = resolve;
      }),
  );
  const pending = activity.respond('chat', 'proposal', setup);
  expect(activity.receipt('chat')).toBeUndefined();
  confirm(docs);
  api.emit('connectors.changed', [docs]);
  await pending;
  expect(activity.receipt('chat')).toMatchObject({ name: 'docs', connected: true });
  expect(JSON.stringify(activity.receipt('chat'))).not.toContain('secret');
  expect(api.callsOf('connectors.test')).toBe(0);
  expect(api.callsOf('session.prompt')).toBe(0);

  const late = activity.respond('chat', 'second', setup);
  api.emit('session.removed', { sessionId: 'chat' });
  confirm(docs);
  await late;
  expect(activity.receipt('chat')).toBeUndefined();
});

it.each(['remove', 'replace', 'reconnect'] as const)(
  'expires saved and in-flight receipts on %s',
  async (change) => {
    let confirm: (reply: Connector) => void = () => {};
    const api = new FakeApi().answer(
      'connectors.respond',
      () =>
        new Promise((resolve) => {
          confirm = resolve;
        }),
    );
    api.setState('open');
    const activity = createConnectorActivity(api);
    const setup = { draft: { ...EMPTY_DRAFT, name: docs.name }, check: ok };
    const save = activity.respond('before', 'proposal', setup);
    api.emit('connectors.changed', [docs]);
    confirm(docs);
    await save;
    expect(activity.receipt('before')).toBeDefined();

    const late = activity.respond('late', 'proposal', setup);
    api.emit('connectors.changed', [docs]);
    if (change === 'reconnect') {
      api.setState('offline');
      api.setState('open');
    } else api.emit('connectors.changed', change === 'remove' ? [] : [{ ...docs, revision: 'replacement' }]);
    confirm(docs);
    await late;
    expect(activity.receipt('before')).toBeUndefined();
    expect(activity.receipt('late')).toBeUndefined();
  },
);

it('recovers a missed connector event without rolling back a later revocation', async () => {
  const granted = { ...docs, name: 'posthog', revision: 'granted', automation: true };
  const revoked = { ...granted, revision: 'revoked', automation: false };
  const api = new FakeApi().answer('connectors.list', () => [revoked]);
  api.state = 'open';
  const store = connectorsStore(api);
  const off = store.subscribe(() => {});
  await flush();
  api.answer('connectors.list', () => [granted]);
  await connectorWrite(api, Promise.resolve([granted]));
  expect(store.getSnapshot().data).toEqual([granted]);
  api.emit('connectors.changed', [revoked]);
  api.answer('connectors.list', () => [revoked]);
  await connectorWrite(api, Promise.resolve([granted]));
  expect(store.getSnapshot().data).toEqual([revoked]);
  const reads = api.callsOf('connectors.list');
  await connectorWrite(api, Promise.resolve([revoked]));
  expect(api.callsOf('connectors.list')).toBe(reads);
  off();
});

it('refreshes both retained snapshots if the user leaves before a grant is confirmed', async () => {
  const granted = { ...docs, name: 'posthog', revision: 'granted', automation: true };
  let mcp: string[] = [];
  const api = new FakeApi()
    .answer('connectors.list', () => (mcp.length ? [granted] : []))
    .answer('automations.list', () => ({
      jobs: [],
      runs: [],
      access: { sentry: false, github: false, mcp },
    }));
  api.state = 'open';
  const connectors = connectorsStore(api);
  const schedules = automationStore(api);
  const leave = [connectors.subscribe(() => {}), schedules.subscribe(() => {})];
  await flush();
  for (const off of leave) off();
  mcp = ['posthog'];
  await connectorWrite(api, Promise.resolve([granted]));
  expect(connectors.getSnapshot().data).toEqual([granted]);
  expect(schedules.getSnapshot().data?.access.mcp).toEqual(mcp);
});
