import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type DaemonProcess,
  DaemonSupervisor,
  describeExitCode,
  MAX_RESTARTS,
  READY_TIMEOUT_MS,
  RESTART_DELAY_MS,
  RESTART_WINDOW_MS,
} from './supervisor.ts';

const HEAP_CORRUPTION = 3221226356;

class FakeDaemon extends EventEmitter implements DaemonProcess {
  kill = vi.fn(() => this.emit('exit', 1));
  ready = (port: number) => this.emit('message', { type: 'ready', port });
}

function setup() {
  const started: { port: number; child: FakeDaemon }[] = [];
  const log: string[] = [];
  const gaveUp = vi.fn();
  const supervisor = new DaemonSupervisor<FakeDaemon>({
    fork: (port) => {
      const child = new FakeDaemon();
      started.push({ port, child });
      return child;
    },
    log: (line) => log.push(line),
    gaveUp,
  });
  const last = () => started.at(-1)?.child as FakeDaemon;
  return { supervisor, started, log, gaveUp, last };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('DaemonSupervisor', () => {
  it('starts a crashed daemon again on the same port and writes the exit code down', async () => {
    const t = setup();
    const port = t.supervisor.start();
    t.last().ready(4321);
    await expect(port).resolves.toBe(4321);

    t.last().emit('exit', HEAP_CORRUPTION);
    expect(t.supervisor.process).toBeNull();
    expect(t.log).toEqual([expect.stringContaining('3221226356, 0xC0000374')]);
    vi.advanceTimersByTime(RESTART_DELAY_MS);
    expect(t.started.map((s) => s.port)).toEqual([0, 4321]);
    expect(t.supervisor.process).toBe(t.last());
    expect(t.gaveUp).not.toHaveBeenCalled();
  });

  it('gives up when it keeps dying, also before it was ready again', () => {
    const t = setup();
    void t.supervisor.start();
    t.last().ready(4321);
    for (let i = 0; i < MAX_RESTARTS; i++) {
      t.last().emit('exit', 1);
      vi.advanceTimersByTime(RESTART_DELAY_MS);
    }
    expect(t.gaveUp).not.toHaveBeenCalled();
    t.last().emit('exit', 1);
    vi.advanceTimersByTime(RESTART_DELAY_MS);
    expect(t.gaveUp).toHaveBeenCalledExactlyOnceWith(1);
    expect(t.started).toHaveLength(1 + MAX_RESTARTS);
  });

  it('forgets crashes from long ago', () => {
    const t = setup();
    void t.supervisor.start();
    for (let i = 0; i < MAX_RESTARTS * 3; i++) {
      t.last().ready(4321);
      vi.advanceTimersByTime(RESTART_WINDOW_MS / MAX_RESTARTS);
      t.last().emit('exit', 1);
      vi.advanceTimersByTime(RESTART_DELAY_MS);
    }
    expect(t.gaveUp).not.toHaveBeenCalled();
  });

  it('never starts it again once the app is quitting, also between a crash and the restart', () => {
    const t = setup();
    void t.supervisor.start();
    t.last().ready(4321);
    t.last().emit('exit', 1);
    t.supervisor.stop();
    vi.advanceTimersByTime(RESTART_DELAY_MS);
    expect(t.started).toHaveLength(1);
  });

  it('rejects when the first start fails, and does not retry it', async () => {
    const t = setup();
    const port = t.supervisor.start();
    t.last().emit('exit', 7);
    await expect(port).rejects.toThrow('daemon exited with 7');
    const slow = setup();
    const never = slow.supervisor.start();
    vi.advanceTimersByTime(READY_TIMEOUT_MS);
    await expect(never).rejects.toThrow('did not start in 15 s');
    vi.advanceTimersByTime(RESTART_DELAY_MS);
    expect(t.started).toHaveLength(1);
    expect(slow.started).toHaveLength(1);
  });
});

describe('describeExitCode', () => {
  it('adds the hex form of a Windows crash, signed or not', () => {
    expect(describeExitCode(1)).toBe('1');
    expect(describeExitCode(HEAP_CORRUPTION)).toBe('3221226356, 0xC0000374');
    expect(describeExitCode(-1073740940)).toBe('-1073740940, 0xC0000374');
  });
});
