import type { ConnectorProposal } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { connectorProposalsStore } from './data.ts';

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
