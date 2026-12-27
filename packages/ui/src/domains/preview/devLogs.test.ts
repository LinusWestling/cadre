import type { DevServerLog, DevServerState } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { devLogKey, devLogs, visibleLog } from './devLogs.ts';

const tail = (chunk: string, runId = 'one', end = chunk.length): DevServerLog => ({ runId, chunk, end });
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
  const api = new FakeApi().answer('devserver.logTail', () => tail('Starting Metro Bundler\n'));
  api.setState('open');
  const store = devLogs(api, devLogKey(nearby) as string);
  const off = store.subscribe(() => {});
  await flush();
  expect(api.calls).toEqual([{ method: 'devserver.logTail', params: owner }]);
  api.emit('devserver.log', { ...owner, repoId: 'child', ...tail('wrong checkout') });
  api.emit('devserver.log', { ...owner, configId: 'other', ...tail('wrong config') });
  const chunk = '\x1b[32mBundled\x1b[0m\n';
  api.emit('devserver.log', { ...owner, ...tail(chunk, 'one', store.getSnapshot().data.end + chunk.length) });
  expect(visibleLog(store.getSnapshot().data)).toBe('Starting Metro Bundler\nBundled\n');
  off();
  expect(api.listeners('devserver.log')).toBe(0);
});

it('keeps cleared lines hidden on reconnect and shows new output even after rollover or a restart', async () => {
  const api = new FakeApi().answer('devserver.logTail', () => tail('ready'));
  api.setState('open');
  const store = devLogs(api, devLogKey(local) as string);
  const off = store.subscribe(() => {});
  await flush();
  const cleared = store.getSnapshot().data;
  api.setState('offline');
  api.setState('open');
  await flush();
  expect(visibleLog(store.getSnapshot().data, cleared)).toBe('');
  api.emit('devserver.log', { ...owner, ...tail('new', 'one', 8) });
  expect(visibleLog(store.getSnapshot().data, cleared)).toBe('new');
  expect(visibleLog(tail('dynew', 'one', 8), cleared)).toBe('new');
  expect(visibleLog(tail('later', 'one', 65000), cleared)).toBe('later');
  api.emit('devserver.log', { ...owner, ...tail('ready', 'two') });
  expect(visibleLog(store.getSnapshot().data, cleared)).toBe('ready');
  off();
  expect(api.listeners('devserver.log')).toBe(0);
});

it('does not reserve space for empty output, including terminal control sequences', () => {
  expect(visibleLog(tail(''))).toBe('');
  expect(visibleLog(tail('\x1b[2K\r \n\x1b[0m'))).toBe('');
});

it('reconnects without duplicating output and discards a late tail on exit', async () => {
  let resolve!: (value: DevServerLog) => void;
  const pending = new Promise<DevServerLog>((done) => {
    resolve = done;
  });
  const api = new FakeApi().answer('devserver.logTail', () => pending);
  api.setState('open');
  const store = devLogs(api, devLogKey(local) as string);
  const off = store.subscribe(() => {});
  api.setState('offline');
  api.answer('devserver.logTail', () => tail('metro\nready\n'));
  api.setState('open');
  api.emit('devserver.log', { ...owner, ...tail('ready\n', 'one', 12) });
  await flush();
  expect(store.getSnapshot().data.chunk).toBe('metro\nready\n');
  off();
  resolve(tail('old output'));
  await flush();
  expect(store.getSnapshot().data.chunk).toBe('');
});
