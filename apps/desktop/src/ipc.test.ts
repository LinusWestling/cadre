import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  listeners: new Map<string, (event: unknown, ...args: unknown[]) => void>(),
  openPath: vi.fn(async () => ''),
  openExternal: vi.fn(async (_url: string) => {}),
  showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: ['/chosen'] })),
}));

vi.mock('electron', () => ({
  dialog: { showOpenDialog: mocks.showOpenDialog },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
      mocks.handlers.set(channel, handler),
    on: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) =>
      mocks.listeners.set(channel, listener),
  },
  shell: { openPath: mocks.openPath, openExternal: mocks.openExternal },
}));

import { registerIpc } from './ipc.ts';

const deps = { comeForward: vi.fn(), quit: vi.fn() };
registerIpc(deps as unknown as Parameters<typeof registerIpc>[0]);
const dir = mkdtempSync(path.join(tmpdir(), 'ipc-open-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const opened = async (name: string) => {
  const file = path.join(dir, name);
  writeFileSync(file, 'x');
  mocks.openPath.mockClear();
  await mocks.handlers.get('desktop:openPath')?.({}, file);
  return mocks.openPath.mock.calls.length > 0;
};

describe('desktop:openPath', () => {
  it('opens documents', async () => {
    for (const name of ['notes.md', 'report.pdf', 'photo.png', 'data.csv', 'main.ts'])
      expect(await opened(name), name).toBe(true);
  });

  // The files an agent can write: opening one of these from a preview would run it.
  it('never opens what the system would run', async () => {
    const mac = ['x.sh', 'x.command', 'x.terminal', 'x.tool', 'x.fileloc', 'x.inetloc'];
    const windows = ['x.com', 'x.pif', 'x.hta', 'x.wsf', 'x.reg', 'x.msc', 'x.cpl'];
    for (const name of [...mac, ...windows]) expect(await opened(name), name).toBe(false);
  });

  it.runIf(process.platform === 'win32')('never opens scripts Windows would interpret', async () => {
    for (const name of ['x.js', 'x.py', 'x.pyw']) expect(await opened(name), name).toBe(false);
  });

  // `a.exe.` and `a.exe ` name the same file as `a.exe` there.
  it('sees through trailing dots and spaces on Windows', async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' });
    try {
      for (const name of ['y.exe.', 'y.exe ', 'y.py. .']) expect(await opened(name), name).toBe(false);
      expect(await opened('notes.md.')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it('labels the native folder picker for its caller', async () => {
  const pick = mocks.handlers.get('desktop:pickFolder');
  await expect(pick?.({})).resolves.toBe('/chosen');
  expect(mocks.showOpenDialog).toHaveBeenLastCalledWith({
    properties: ['openDirectory'],
    title: 'Open repository',
  });
  await expect(pick?.({}, 'worktrees')).resolves.toBe('/chosen');
  expect(mocks.showOpenDialog).toHaveBeenLastCalledWith({
    properties: ['openDirectory'],
    title: 'Choose worktree folder',
  });
});

it('opens only https pages in the browser, and says whether it did', async () => {
  const open = mocks.handlers.get('desktop:openInBrowser');
  await expect(open?.({}, 'https://example.test/a')).resolves.toBe(true);
  for (const other of [
    'http://example.test',
    'file:///etc/hosts',
    'x',
    undefined,
    { href: 'https://x.test' },
  ])
    await expect(open?.({}, other)).resolves.toBe(false);
  expect(mocks.openExternal.mock.calls).toEqual([['https://example.test/a']]);
  mocks.openExternal.mockRejectedValueOnce(new Error('no browser'));
  await expect(open?.({}, 'https://example.test/a')).resolves.toBe(false);
});

it('brings the window forward when the page asks, and does nothing else then', () => {
  mocks.listeners.get('desktop:comeForward')?.({});
  expect(deps.comeForward.mock.calls).toEqual([[]]);
  expect(deps.quit).not.toHaveBeenCalled();
});

it('answers every channel that the page’s bridge uses, in the way it is used', () => {
  const preload = readFileSync(new URL('./preload.cts', import.meta.url), 'utf8');
  const used = (how: string) =>
    [...preload.matchAll(new RegExp(`ipcRenderer\\.(?:${how})\\(\\s*'(desktop:[^']+)'`, 'g'))]
      .map((found) => found[1]!)
      // Crash reports have their own registration and test.
      .filter((channel) => !channel.startsWith('desktop:crash-'));
  const invoked = used('invoke');
  const sent = used('send|sendSync');
  expect(invoked).toContain('desktop:openInBrowser');
  expect(sent).toContain('desktop:comeForward');
  for (const channel of invoked) expect(mocks.handlers.has(channel), channel).toBe(true);
  for (const channel of sent) expect(mocks.listeners.has(channel), channel).toBe(true);
});
