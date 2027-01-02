import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { envVar, type UpdateEvent } from '@aieditor/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  checkForUpdates: vi.fn(),
  installed: '0.2.42',
  downloadUpdate: vi.fn(),
  quitAndInstall: vi.fn(),
  setFeedURL: vi.fn(),
  downloadedUpdateHelper: { file: null as string | null },
}));

vi.mock('electron', () => {
  const squirrel = Object.assign(new EventEmitter(), {
    checkForUpdates: () => squirrel.emit('update-downloaded'),
  });
  return {
    app: {
      isPackaged: true,
      getVersion: () => mocks.installed,
      getAppPath: () => '/missing',
      relaunch: vi.fn(),
      exit: vi.fn(),
    },
    autoUpdater: squirrel,
  };
});

vi.mock('electron-updater', () => ({
  autoUpdater: Object.assign(new EventEmitter(), mocks),
}));

import { autoUpdater } from 'electron-updater';
import { createUpdater } from './updater.ts';

const oldVersion = '0.2.43';
const newest = '0.2.47';
const fullNotes = Array.from({ length: 5 }, (_, i) => ({
  version: `0.2.${47 - i}`,
  note: `Change in 0.2.${47 - i}`,
}));
let dir: string;
let nextVersion: string;
let cancel: ReturnType<typeof vi.fn>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function offer(version: string) {
  nextVersion = version;
  return {
    isUpdateAvailable: true,
    updateInfo: { version, releaseNotes: fullNotes.slice(47 - Number(version.split('.')[2])) },
    cancellationToken: { cancel },
  };
}

function finishDownload(version: string) {
  const downloadedFile = path.join(dir, version);
  writeFileSync(downloadedFile, version);
  mocks.downloadedUpdateHelper.file = downloadedFile;
  autoUpdater.emit('update-downloaded', { ...offer(version).updateInfo, downloadedFile } as never);
  return [downloadedFile];
}

async function setup() {
  const events: UpdateEvent[] = [];
  const shutdown = vi.fn(async () => {});
  const updater = createUpdater((event) => events.push(event), shutdown);
  await updater.check();
  return { updater, events, shutdown };
}

describe('createUpdater checks', () => {
  beforeEach(() => {
    vi.stubEnv(envVar('UPDATE_URL'), 'https://updates.example.test');
    vi.stubEnv('APPIMAGE', '/fake/App.AppImage');
    dir = mkdtempSync(path.join(tmpdir(), 'updater-test-'));
    autoUpdater.removeAllListeners();
    cancel = vi.fn();
    mocks.downloadedUpdateHelper.file = null;
    mocks.checkForUpdates.mockImplementation(async () => offer(oldVersion));
    mocks.downloadUpdate.mockImplementation(async () => finishDownload(nextVersion));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('checks on launch and on activity, throttling repeated focus events', async () => {
    vi.useFakeTimers();
    const updater = createUpdater(
      () => {},
      async () => {},
    );
    updater.start();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocks.checkForUpdates).toHaveBeenCalledTimes(1);

    updater.activity();
    expect(mocks.checkForUpdates).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
    updater.activity();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(updater.state()).toMatchObject({ state: 'downloaded', version: oldVersion });
    expect(mocks.downloadUpdate).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(mocks.checkForUpdates).toHaveBeenCalledTimes(3);
  });

  it('replaces a ready update in the background without flicker and keeps the full changelog', async () => {
    const { updater, events } = await setup();
    expect(updater.state()).toMatchObject({ state: 'downloaded', version: oldVersion });
    expect(autoUpdater.fullChangelog).toBe(true);
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false);
    mocks.checkForUpdates.mockImplementation(async () => offer(newest));
    events.length = 0;
    await updater.check();
    expect(events).toHaveLength(1);
    expect(updater.state()).toMatchObject({ state: 'downloaded', version: newest, notes: fullNotes });
  });

  it('lists only what is new to this app, from its own channel', async () => {
    const noted = (...versions: string[]) =>
      versions.map((version) => ({ version, note: `Change in ${version}` }));
    const all = noted('1.1.0', '1.1.0-beta.11', '1.1.0-beta.10', '1.1.0-beta.9', '1.0.61');
    const notesFor = async (installed: string, version: string) => {
      mocks.installed = installed;
      mocks.checkForUpdates.mockImplementation(async () => ({
        ...offer(version),
        updateInfo: { version, releaseNotes: all },
      }));
      mocks.downloadUpdate.mockRejectedValue(new Error('not needed'));
      const { events } = await setup();
      return events.find((e) => e.state === 'available')?.notes?.map((n) => n.version);
    };
    try {
      expect(await notesFor('1.1.0-beta.9', '1.1.0-beta.11')).toEqual(['1.1.0-beta.11', '1.1.0-beta.10']);
      expect(await notesFor('1.0.61', '1.1.0')).toEqual(['1.1.0']);
      expect(autoUpdater.allowPrerelease).toBe(false);
    } finally {
      mocks.installed = '0.2.42';
    }
  });

  it('keeps the ready release for the same or older version, no update, or a feed error', async () => {
    const { updater, events } = await setup();
    events.length = 0;
    await updater.check();
    mocks.checkForUpdates.mockImplementationOnce(async () => offer('0.2.42'));
    await updater.check();
    mocks.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: false });
    await updater.check();
    mocks.checkForUpdates.mockRejectedValueOnce(new Error('offline'));
    await updater.check();
    expect(events).toEqual([]);
    expect(mocks.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(updater.state()).toMatchObject({ state: 'downloaded', version: oldVersion });
  });

  it.each(['deleted', 'replaced', 'pointer cleared'])(
    'withdraws an unusable installer (%s) and retries',
    async (loss) => {
      const { updater, shutdown } = await setup();
      const file = mocks.downloadedUpdateHelper.file as string;
      mocks.checkForUpdates.mockImplementation(async () => offer(newest));
      mocks.downloadUpdate.mockImplementationOnce(async () => {
        if (loss === 'deleted') rmSync(file);
        if (loss === 'replaced') writeFileSync(file, 'different installer');
        if (loss === 'pointer cleared') mocks.downloadedUpdateHelper.file = null;
        throw new Error('transfer failed');
      });
      await updater.check();
      expect(updater.state()).toMatchObject({ state: 'error', error: 'transfer failed' });
      await updater.restart();
      expect(shutdown).not.toHaveBeenCalled();
      await updater.check();
      expect(updater.state()).toMatchObject({ state: 'downloaded', version: newest });
    },
  );

  it('caps the final feed check and ignores a newer result arriving after the cap', async () => {
    vi.useFakeTimers();
    const { updater, shutdown } = await setup();
    const feed = deferred<ReturnType<typeof offer>>();
    mocks.checkForUpdates.mockReturnValueOnce(feed.promise);
    const restart = updater.restart();
    await vi.advanceTimersByTimeAsync(4999);
    expect(shutdown).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await restart;
    expect(mocks.quitAndInstall).toHaveBeenCalledTimes(1);
    feed.resolve(offer(newest));
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it('downloads the release found at restart and waits for it before installing once', async () => {
    const { updater, shutdown } = await setup();
    const transfer = deferred<string[]>();
    mocks.checkForUpdates.mockImplementation(async () => offer(newest));
    mocks.downloadUpdate.mockReturnValueOnce(transfer.promise);
    const installing = deferred<void>();
    shutdown.mockReturnValueOnce(installing.promise);
    const restart = updater.restart();
    await vi.waitFor(() =>
      expect(updater.state()).toMatchObject({
        state: 'downloaded',
        version: oldVersion,
        installing: true,
        gettingVersion: newest,
      }),
    );
    await Promise.all([updater.check(), updater.restart()]);
    expect(mocks.downloadUpdate).toHaveBeenCalledTimes(2);
    expect(shutdown).not.toHaveBeenCalled();
    transfer.resolve(finishDownload(newest));
    await vi.waitFor(() => expect(shutdown).toHaveBeenCalledOnce());
    await Promise.all([updater.check(), updater.restart()]);
    expect(mocks.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(mocks.downloadUpdate).toHaveBeenCalledTimes(2);
    expect(mocks.quitAndInstall).not.toHaveBeenCalled();
    installing.resolve();
    await restart;
    expect(updater.state()).toMatchObject({ version: newest, installing: true });
    expect(updater.state().gettingVersion).toBeUndefined();
    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(mocks.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it('joins a background transfer, cancels after two minutes and waits for cleanup before falling back', async () => {
    vi.useFakeTimers();
    const { updater, shutdown } = await setup();
    const transfer = deferred<string[]>();
    mocks.checkForUpdates.mockImplementation(async () => offer(newest));
    mocks.downloadUpdate.mockReturnValueOnce(transfer.promise);
    const check = updater.check();
    await vi.advanceTimersByTimeAsync(0);
    expect(updater.state()).toMatchObject({ state: 'downloaded', version: oldVersion });
    const restart = updater.restart();
    expect(updater.state()).toMatchObject({ gettingVersion: newest });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(cancel).toHaveBeenCalledOnce();
    expect(mocks.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(mocks.downloadUpdate).toHaveBeenCalledTimes(2);
    expect(shutdown).not.toHaveBeenCalled();
    transfer.reject(new Error('cancelled'));
    await Promise.all([restart, check]);
    expect(updater.state()).toMatchObject({ version: oldVersion, installing: true });
    expect(updater.state().gettingVersion).toBeUndefined();
    expect(mocks.quitAndInstall).toHaveBeenCalledOnce();
  });

  it('installs the ready version if the newer download fails without invalidating it', async () => {
    const { updater } = await setup();
    mocks.checkForUpdates.mockImplementation(async () => offer(newest));
    mocks.downloadUpdate.mockRejectedValueOnce(new Error('offline'));
    await updater.restart();
    expect(updater.state()).toMatchObject({ version: oldVersion, installing: true });
    expect(mocks.quitAndInstall).toHaveBeenCalledOnce();
  });

  it('keeps the app running if cancellation clears the ready file', async () => {
    vi.useFakeTimers();
    const { updater, shutdown } = await setup();
    const file = mocks.downloadedUpdateHelper.file as string;
    const transfer = deferred<string[]>();
    cancel.mockImplementation(() => {
      rmSync(file);
      transfer.reject(new Error('cancelled'));
    });
    mocks.checkForUpdates.mockImplementation(async () => offer(newest));
    mocks.downloadUpdate.mockReturnValueOnce(transfer.promise);
    const restart = updater.restart();
    await vi.advanceTimersByTimeAsync(120_000);
    await restart;
    expect(updater.state()).toMatchObject({ state: 'error' });
    expect(shutdown).not.toHaveBeenCalled();
  });

  it('keeps the periodic timer after a feed access error', async () => {
    vi.useFakeTimers();
    mocks.checkForUpdates.mockImplementation(async () => {
      throw new Error('HttpError: 404');
    });
    const updater = createUpdater(
      () => {},
      async () => {},
    );
    updater.start();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(updater.state().state).toBe('error');
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(mocks.checkForUpdates).toHaveBeenCalledTimes(2);
  });
});

describe('createUpdater without a feed', () => {
  it('reports updates as off with the reason, not as up to date, and never checks', async () => {
    vi.stubEnv(envVar('UPDATE_URL'), undefined);
    vi.stubEnv('APPIMAGE', '/fake/App.AppImage');
    const saved = process.resourcesPath;
    Object.defineProperty(process, 'resourcesPath', { value: '/no-such-dir', configurable: true });
    try {
      const events: UpdateEvent[] = [];
      const u = createUpdater(
        (e) => events.push(e),
        async () => {},
      );
      await u.check();
      expect(u.state()).toMatchObject({ state: 'off', reason: 'no update feed configured' });
      expect(events.some((e) => e.state === 'none')).toBe(false);
      expect(mocks.checkForUpdates).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(process, 'resourcesPath', { value: saved, configurable: true });
      vi.unstubAllEnvs();
    }
  });
});

it('routes Store checks away from electron-updater even when a feed override exists', async () => {
  const saved = Object.getOwnPropertyDescriptor(process, 'windowsStore');
  Object.defineProperty(process, 'windowsStore', { value: true, configurable: true });
  vi.stubEnv(envVar('UPDATE_URL'), 'https://example.test');
  try {
    mocks.checkForUpdates.mockClear();
    const beforeInstall = vi.fn();
    // A missing window prevents a native call and reports a Store-specific failure.
    const updater = createUpdater(vi.fn(), beforeInstall);
    await updater.check();
    await updater.restart();
    expect(updater.state()).toEqual({ state: 'error', error: expect.stringContaining('Microsoft Store') });
    expect(mocks.checkForUpdates).not.toHaveBeenCalled();
    expect(beforeInstall).not.toHaveBeenCalled();
  } finally {
    if (saved) Object.defineProperty(process, 'windowsStore', saved);
    else Reflect.deleteProperty(process, 'windowsStore');
    vi.unstubAllEnvs();
  }
});
