import { expect, it } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { syncStatus } from './data.ts';

it('keeps current import activity over late status, then reloads on reconnect', async () => {
  const api = new FakeApi();
  const row = { repo: 'team/app', busy: true, lastSync: null, added: 0, enabledAt: 1 };
  let reply!: () => void;
  api.answer(
    'plan.syncStatus',
    () =>
      new Promise<[]>((resolve) => {
        reply = () => resolve([]);
      }),
  );
  api.setState('open');
  const store = syncStatus(api);
  const stop = store.subscribe(() => {});
  api.emit('plan.sync', [row]);
  reply();
  await flush();
  expect(store.getSnapshot().data).toEqual([row]);
  api.setState('offline');
  api.setState('open');
  reply();
  await flush();
  expect(store.getSnapshot().data).toEqual([]);
  stop();
  expect(api.listeners('plan.sync')).toBe(0);
});
