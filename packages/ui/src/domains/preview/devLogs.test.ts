import type { DevServerState } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { devLogKey, devLogs, visibleLog } from './devLogs.ts';

const owner = { repoId: 'parent', configId: 'metro' };
const local: DevServerState = { ...owner, status: 'running', pid: 12 };
const detected = { port: 8081, pid: 12, command: 'expo start', cwd: '/app' };
const external: DevServerState = {
  repoId: 'child',
  configId: 'detected:8081',
  status: 'running',
  pid: 12,
  detected,
};

it('reads the managed Metro process in a nearby workspace and ignores external servers', async () => {
  const nearby = { ...external, detected: { ...detected, managed: owner } };
  expect(devLogKey(external)).toBeNull();
  expect(devLogKey(undefined)).toBeNull();
  expect(devLogKey(nearby)).toBe(devLogKey(local));
  expect(devLogKey({ ...owner, status: 'stopped' })).toBe(devLogKey(local));
  const api = new FakeApi().answer('devserver.logs', () => 'Starting Metro Bundler\n');
  api.setState('open');
  const store = devLogs(api, devLogKey(nearby) as string);
  const off = store.subscribe(() => {});
  await flush();
  expect(api.calls).toEqual([{ method: 'devserver.logs', params: { ...owner, tail: 500 } }]);
  api.emit('devserver.log', { ...owner, repoId: 'child', chunk: 'wrong checkout' });
  api.emit('devserver.log', { ...owner, configId: 'other', chunk: 'wrong config' });
  api.emit('devserver.log', { ...owner, chunk: '\x1b[32mBundled\x1b[0m\n' });
  expect(visibleLog(store.getSnapshot().data)).toBe('Starting Metro Bundler\nBundled\n');
  store.set('');
  expect(visibleLog(store.getSnapshot().data)).toBe('');
  api.emit('devserver.log', { ...owner, chunk: 'another bundle' });
  expect(store.getSnapshot().data).toBe('another bundle');
  api.emit('devserver.log', { ...owner, reset: true, chunk: 'restarted' });
  expect(store.getSnapshot().data).toBe('restarted');
  off();
  expect(api.listeners('devserver.log')).toBe(0);
});

it('does not reserve space for empty output, including terminal control sequences', () => {
  expect(visibleLog('')).toBe('');
  expect(visibleLog('\x1b[2K\r \n\x1b[0m')).toBe('');
});

it('reconnects without duplicating output and discards a late tail on exit', async () => {
  let resolve!: (value: string) => void;
  const pending = new Promise<string>((done) => {
    resolve = done;
  });
  const api = new FakeApi().answer('devserver.logs', () => pending);
  api.setState('open');
  const store = devLogs(api, devLogKey(local) as string);
  const off = store.subscribe(() => {});
  api.setState('offline');
  api.answer('devserver.logs', () => 'metro\nready\n');
  api.setState('open');
  api.emit('devserver.log', { ...owner, chunk: 'ready\n' });
  await flush();
  expect(store.getSnapshot().data).toBe('metro\nready\n');
  off();
  resolve('old output');
  await flush();
  expect(store.getSnapshot().data).toBe('');
});
