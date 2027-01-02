import type { TerminalInfo } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { deferred } from '../../../test/support/deferred.ts';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { terminalLists } from './data.ts';

const shell = (repoId: string, id: string): TerminalInfo => ({
  id,
  repoId,
  alive: true,
  cwd: '/',
  cols: 80,
  rows: 24,
  title: id,
});

it('isolates a late list and launch from a new project even if its own load failed', async () => {
  const old = deferred<TerminalInfo[]>();
  const api = new FakeApi().answer('terminal.list', ({ repoId }) => {
    if (repoId === 'a') return old.promise;
    throw new Error('offline');
  });
  api.setState('open');
  const a = terminalLists(api, 'a');
  const off = a.subscribe(() => {});
  off();
  const b = terminalLists(api, 'b');
  const stop = b.subscribe(() => {});
  old.resolve([shell('a', 'old')]);
  api.emit('terminal.opened', shell('a', 'late'));
  await flush();
  expect(b.getSnapshot().error).toBeTruthy();
  expect(b.getSnapshot().data).toEqual([]);
  stop();
  expect(api.listeners('terminal.opened')).toBe(0);
});

it('replays openings and exits over a slow snapshot and retains finished command output', async () => {
  const result = deferred<TerminalInfo[]>();
  const api = new FakeApi().answer('terminal.list', () => result.promise);
  api.setState('open');
  const store = terminalLists(api, 'a');
  const stop = store.subscribe(() => {});
  api.emit('terminal.opened', { ...shell('a', 'run'), command: {} });
  api.emit('terminal.exit', { terminalId: 'run', exitCode: 0 });
  api.emit('terminal.exit', { terminalId: 'old', exitCode: 0 });
  result.resolve([shell('a', 'old')]);
  await flush();
  expect(store.getSnapshot().data).toMatchObject([{ id: 'run', alive: false, command: { exitCode: 0 } }]);
  api.emit('terminal.exit', { terminalId: 'run', exitCode: null });
  expect(store.getSnapshot().data).toEqual([]);
  stop();
});
