import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type IpcMainEvent, type IpcMainInvokeEvent, ipcMain } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAppearanceStore } from './appearance.ts';
import { registerIpc } from './ipc.ts';

vi.mock('electron', () => ({ ipcMain: { on: vi.fn(), handle: vi.fn() } }));

let dir: string;
let file: string;
const purple = '{"hue":284}';
const teal = '{"hue":179}';

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'appearance-'));
  file = path.join(dir, 'appearance.json');
});

afterEach(async () => {
  vi.clearAllMocks();
  await rm(dir, { recursive: true, force: true });
});

async function startMain() {
  vi.clearAllMocks();
  registerIpc({
    appVersion: 'test',
    appearance: await createAppearanceStore(dir),
    comeForward: vi.fn(),
    quit: vi.fn(),
    menuSubscribe: vi.fn(),
    setOverlayColors: vi.fn(),
    updater: {
      support: { enabled: false, reason: 'test' },
      state: () => ({ state: 'none' }),
      check: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      activity: vi.fn(),
      restart: vi.fn(),
    },
  });
  const read = vi.mocked(ipcMain.on).mock.calls.find(([channel]) => channel === 'desktop:readAppearance');
  const save = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === 'desktop:saveAppearance');
  if (!read || !save) throw new Error('Missing appearance IPC handlers');

  return (port: number) => {
    const senderFrame = { url: `http://127.0.0.1:${port}/` };
    return {
      readAppearance() {
        const event = { senderFrame } as IpcMainEvent;
        read[1](event);
        return event.returnValue;
      },
      saveAppearance(json: string) {
        return save[1]({ senderFrame } as IpcMainInvokeEvent, json);
      },
    };
  };
}

it('serves the latest saved appearance on reload and from a new daemon port after restart', async () => {
  const windowAt = await startMain();
  const first = windowAt(49101);
  expect(first.readAppearance()).toBeNull();
  await first.saveAppearance(purple);
  expect(windowAt(49101).readAppearance()).toBe(purple);

  const afterRestart = await startMain();
  expect(afterRestart(49102).readAppearance()).toBe(purple);
});

it('serializes overlapping saves and publishes each value only after it is written', async () => {
  const store = await createAppearanceStore(dir);
  const first = store.saveAppearance(purple);
  const last = store.saveAppearance(teal);
  expect(store.readAppearance()).toBeNull();
  await first;
  expect(store.readAppearance()).toBe(purple);
  await last;
  expect(store.readAppearance()).toBe(teal);
  expect(await readFile(file, 'utf8')).toBe(teal);
  expect((await readdir(dir)).sort()).toEqual(['appearance-default-theme', 'appearance.json']);
});

it('rejects invalid payloads and bounds both saves and startup reads in UTF-8 bytes', async () => {
  const store = await createAppearanceStore(dir);
  const atLimit = JSON.stringify({ label: `${'é'.repeat(2041)}ab` });
  expect(Buffer.byteLength(atLimit)).toBe(4096);
  await store.saveAppearance(atLimit);
  expect((await createAppearanceStore(dir)).readAppearance()).toBe(atLimit);

  for (const invalid of ['{', '[]', 'null', 'true', {}, `${atLimit} `]) {
    await expect(store.saveAppearance(invalid)).rejects.toThrow('Appearance must be a JSON object');
  }
  expect(store.readAppearance()).toBe(atLimit);
  expect(await readFile(file, 'utf8')).toBe(atLimit);
  await writeFile(file, `${atLimit} `);
  expect((await createAppearanceStore(dir)).readAppearance()).toBeNull();
  await writeFile(file, '{"broken":');
  expect((await createAppearanceStore(dir)).readAppearance()).toBeNull();
});

it('rejects a failed replacement, keeps the last successful value and allows a retry', async () => {
  const backup = path.join(dir, 'backup.json');
  const windowAt = await startMain();
  const renderer = windowAt(49101);
  await renderer.saveAppearance(purple);
  await rename(file, backup);
  await mkdir(file);

  await expect(renderer.saveAppearance(teal)).rejects.toThrow();
  expect(renderer.readAppearance()).toBe(purple);
  expect(await readFile(backup, 'utf8')).toBe(purple);
  expect((await readdir(dir)).sort()).toEqual(['appearance-default-theme', 'appearance.json', 'backup.json']);
  expect((await createAppearanceStore(dir)).readAppearance()).toBeNull();

  await rm(file, { recursive: true });
  await renderer.saveAppearance(teal);
  expect(renderer.readAppearance()).toBe(teal);
  expect(await readFile(file, 'utf8')).toBe(teal);
});

it('sets dark before the first window and preserves that default after the daemon has logged a launch', async () => {
  const native = vi.fn();
  const first = await createAppearanceStore(dir, native);
  expect(first.defaultTheme).toBe('dark');
  expect(native).toHaveBeenLastCalledWith('dark');

  await mkdir(path.join(dir, 'logs'));
  await writeFile(path.join(dir, 'logs', 'daemon.log'), 'started');
  const restarted = await createAppearanceStore(dir, native);
  expect(restarted.defaultTheme).toBe('dark');
  expect(native).toHaveBeenLastCalledWith('dark');

  await restarted.saveAppearance('{"theme":"system"}');
  expect(native).toHaveBeenLastCalledWith('system');
  expect((await createAppearanceStore(dir, native)).readAppearance()).toBe('{"theme":"system"}');
  expect(native).toHaveBeenLastCalledWith('system');
});

it.each(['settings.json', 'repos.json', 'logs/daemon.log', 'logs/daemon.log.1'])(
  'keeps the system theme for an older profile with %s and no saved appearance',
  async (evidence) => {
    const file = path.join(dir, evidence);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '{}');
    const native = vi.fn();
    const store = await createAppearanceStore(dir, native);
    expect(store.defaultTheme).toBe('system');
    expect(native).toHaveBeenLastCalledWith('system');
    expect(store.readAppearance()).toBeNull();
    await store.saveAppearance('{"theme":"light"}');
    expect(native).toHaveBeenLastCalledWith('light');
  },
);

it('preserves System when existing profile data cannot be inspected', async () => {
  // A file in place of the log directory makes stat fail with ENOTDIR, not ENOENT.
  await writeFile(path.join(dir, 'logs'), '');
  expect((await createAppearanceStore(dir)).defaultTheme).toBe('system');
});
