import { afterEach, describe, expect, it, vi } from 'vitest';
import { idleRestart, restartIfIdle } from './idleRestart.ts';

describe('restart when idle', () => {
  afterEach(() => idleRestart.set(false));

  it('restarts once nothing works, and only once', async () => {
    const restart = vi.fn();
    idleRestart.set(true);
    await restartIfIdle(async () => true, restart);
    expect(restart).not.toHaveBeenCalled();
    await restartIfIdle(async () => false, restart);
    await restartIfIdle(async () => false, restart);
    expect(restart).toHaveBeenCalledTimes(1);
    expect(idleRestart.get()).toBe(false);
  });

  it('a cancel while the sessions are being read wins', async () => {
    const restart = vi.fn();
    idleRestart.set(true);
    let answer = (_: boolean) => {};
    const look = restartIfIdle(() => new Promise((r) => (answer = r)), restart);
    idleRestart.set(false);
    answer(false);
    await look;
    expect(restart).not.toHaveBeenCalled();
  });

  it('a look from a cancelled plan does not act for the next one', async () => {
    const restart = vi.fn();
    idleRestart.set(true);
    let answer = (_: boolean) => {};
    const look = restartIfIdle(() => new Promise((r) => (answer = r)), restart);
    idleRestart.set(false);
    idleRestart.set(true);
    answer(false);
    await look;
    expect(restart).not.toHaveBeenCalled();
    expect(idleRestart.get()).toBe(true);
  });

  it('waits when the sessions could not be read', async () => {
    const restart = vi.fn();
    idleRestart.set(true);
    await restartIfIdle(() => Promise.reject(new Error('offline')), restart);
    expect(restart).not.toHaveBeenCalled();
    expect(idleRestart.get()).toBe(true);
  });
});
