import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createInstaller, type InstallSteps, type SquirrelUpdater, squirrelStage } from './install.ts';

function rig(over: Partial<InstallSteps> = {}) {
  const calls: string[] = [];
  const steps: InstallSteps = {
    prepare: async () => void calls.push('prepare'),
    shutdown: async () => void calls.push('shutdown'),
    quitAndInstall: () => void calls.push('quitAndInstall'),
    failed: (e) => void calls.push(`failed: ${e}`),
    recover: () => void calls.push('recover'),
    ...over,
  };
  return { calls, installer: createInstaller(steps) };
}

describe('createInstaller', () => {
  it('prepares, stops the daemon, then installs, once however often it is asked', async () => {
    const { calls, installer } = rig();
    await Promise.all([installer.install(), installer.install()]);
    await installer.install();
    expect(calls).toEqual(['prepare', 'shutdown', 'quitAndInstall']);
  });

  it('stops nothing when preparing fails, and can be retried', async () => {
    let fail = true;
    const { calls, installer } = rig({
      prepare: async () => {
        if (fail) {
          expect(installer.error()).toBe(true);
          throw new Error('bad signature');
        }
      },
    });
    await installer.install();
    expect(calls).toEqual(['failed: bad signature']);
    expect(installer.error()).toBe(false);
    fail = false;
    await installer.install();
    expect(calls.slice(1)).toEqual(['shutdown', 'quitAndInstall']);
  });

  it('relaunches once when installing fails after the daemon stopped', async () => {
    const { calls, installer } = rig({
      quitAndInstall: () => {
        installer.error();
        throw new Error('no installer');
      },
    });
    await installer.install();
    expect(calls).toEqual(['prepare', 'shutdown', 'recover']);
  });
});

describe('squirrelStage', () => {
  function fakeSquirrel() {
    const native = Object.assign(new EventEmitter(), { checkForUpdates: vi.fn() });
    const stage = squirrelStage(native as unknown as SquirrelUpdater, 1000);
    const update = {};
    return { native, stage, update };
  }

  it('waits for Squirrel to take the update and does not ask twice', async () => {
    const { native, stage, update } = fakeSquirrel();
    const first = stage.prepare(update);
    await Promise.resolve();
    native.emit('update-downloaded');
    await first;
    await stage.prepare(update);
    expect(native.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it('stages the replacement even when it already staged an earlier release', async () => {
    const { native, stage, update } = fakeSquirrel();
    const first = stage.prepare(update);
    await Promise.resolve();
    native.emit('update-downloaded');
    await first;
    const newest = stage.prepare({});
    await Promise.resolve();
    expect(native.checkForUpdates).toHaveBeenCalledTimes(2);
    native.emit('update-downloaded');
    await newest;
  });

  it('rejects on a Squirrel error and asks again on retry', async () => {
    const { native, stage, update } = fakeSquirrel();
    const first = stage.prepare(update);
    await Promise.resolve();
    native.emit('error', new Error('code signature'));
    await expect(first).rejects.toThrow('code signature');
    const second = stage.prepare(update);
    await Promise.resolve();
    native.emit('update-downloaded');
    await second;
    expect(native.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('gives up when Squirrel never answers', async () => {
    vi.useFakeTimers();
    try {
      const { native, stage, update } = fakeSquirrel();
      const result = expect(stage.prepare(update)).rejects.toThrow('in time');
      await vi.advanceTimersByTimeAsync(1000);
      await result;
      expect(stage.pending()).toBe(true);
      const retry = stage.prepare(update);
      expect(native.checkForUpdates).toHaveBeenCalledOnce();
      native.emit('update-downloaded');
      await retry;
      expect(stage.pending()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
