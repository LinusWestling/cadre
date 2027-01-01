import { expect, it, vi } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { closeSetupTerminal, setupCommandKey } from './setupTerminal.ts';

const command = { backend: 'codex-acp', kind: 'install', repoId: 'project' } as const;
const terminal = {
  id: 'setup-pty',
  repoId: command.repoId,
  cwd: '/project',
  title: 'Codex install',
  alive: true,
  cols: 80,
  rows: 24,
};

it('finds and closes the keyed terminal on reconnect when the launch reply was lost', async () => {
  const api = new FakeApi().answer('terminal.list', () => [terminal]).answer('terminal.close', () => null);
  const closed = vi.fn();
  const launch = Promise.reject(new Error('disconnected'));
  const cancel = closeSetupTerminal(api, command, launch, closed, vi.fn());
  void launch.catch(() => {});
  await cancel();
  expect(closed).not.toHaveBeenCalled();
  api.setState('open');
  await flush();
  expect(api.calls).toEqual([
    { method: 'terminal.list', params: { repoId: command.repoId, key: setupCommandKey(command) } },
    { method: 'terminal.close', params: { terminalId: terminal.id } },
  ]);
  expect(closed).toHaveBeenCalledOnce();
});

it('keeps the watch until a close rejected at disconnect can be retried', async () => {
  const api = new FakeApi().answer('terminal.close', () => {
    api.setState('offline');
    throw new Error('disconnected');
  });
  const closed = vi.fn();
  const failed = vi.fn();
  api.setState('open');
  await closeSetupTerminal(api, command, Promise.resolve(terminal), closed, failed)();
  expect(closed).not.toHaveBeenCalled();
  expect(failed).not.toHaveBeenCalled();
  api.answer('terminal.close', () => null);
  api.setState('open');
  await flush();
  expect(api.callsOf('terminal.close')).toBe(2);
  expect(closed).toHaveBeenCalledOnce();
});
