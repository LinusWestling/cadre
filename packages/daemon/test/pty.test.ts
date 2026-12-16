import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { guardPty, type Pty, ptyEnv, spawnPty } from '../src/modules/terminal/pty.ts';

/** What node-pty is told, and a way to let its process exit. */
function fakePty() {
  const calls: string[] = [];
  const exits: Array<(e: { exitCode: number }) => void> = [];
  const raw = {
    pid: 0,
    onData: () => ({ dispose() {} }),
    onExit: (fn: (e: { exitCode: number }) => void) => {
      exits.push(fn);
      return { dispose() {} };
    },
    write: (d: string | Buffer) => void calls.push(`write ${d}`),
    resize: (c: number, r: number) => void calls.push(`resize ${c}x${r}`),
    kill: (sig?: string) => void calls.push(`kill ${sig ?? '-'}`),
  };
  return { raw, calls, exit: (exitCode: number) => exits.forEach((fn) => void fn({ exitCode })) };
}

describe('guardPty', () => {
  it('Windows: one kill, and nothing after it', () => {
    const f = fakePty();
    const pty = guardPty(f.raw, 'win32');
    pty.write('a');
    pty.kill('SIGTERM');
    pty.kill('SIGKILL');
    pty.resize(80, 24);
    pty.write('b');
    expect(f.calls).toEqual(['write a', 'kill -']);
  });

  it('elsewhere: a second, stronger signal still goes through', () => {
    const f = fakePty();
    const pty = guardPty(f.raw, 'darwin');
    pty.kill();
    pty.kill('SIGKILL');
    expect(f.calls).toEqual(['kill SIGHUP', 'kill SIGKILL']);
  });

  it.each(['win32', 'darwin'] as const)('%s: nothing reaches a process that exited', (platform) => {
    const f = fakePty();
    const pty = guardPty(f.raw, platform);
    const codes: Array<number | null> = [];
    pty.onExit((e) => codes.push(e.exitCode));
    f.exit(3);
    pty.write('a');
    pty.resize(80, 24);
    pty.kill();
    expect(codes).toEqual([3]);
    expect(f.calls).toEqual([]);
  });

  it('follows a pid that is known only after the start', () => {
    const f = fakePty();
    const pty = guardPty(f.raw, 'win32');
    expect(pty.pid).toBe(0);
    f.raw.pid = 42;
    expect(pty.pid).toBe(42);
  });
});

/** Issue #60: on Windows this ended the whole process with 0xC0000374 (the test runner reports a dead worker). */
describe('spawnPty', () => {
  it('survives many terminals opening while others are closed twice or exit', async () => {
    const open = (script: string) => {
      const pty = spawnPty({
        command: process.execPath,
        args: ['-e', script],
        cwd: tmpdir(),
        env: ptyEnv(process.env),
        cols: 80,
        rows: 24,
      });
      const exited = new Promise<void>((resolve) => pty.onExit(() => resolve()));
      const printed = new Promise<void>((resolve) => pty.onData(() => resolve()));
      return { pty, exited, printed };
    };
    const closeTwice = (pty: Pty) => {
      pty.resize(100, 30);
      pty.kill();
      pty.resize(90, 20);
      pty.kill();
    };
    for (let round = 0; round < 6; round++) {
      const running = Array.from({ length: 4 }, () => open("console.log('up'); setInterval(() => {}, 1000)"));
      await Promise.all(running.map((t) => t.printed));
      expect(running.every((t) => t.pty.pid > 0)).toBe(true);
      const ending = Array.from({ length: 4 }, () => open("console.log('bye')"));
      for (const t of running) closeTwice(t.pty);
      await Promise.all([...running, ...ending].map((t) => t.exited));
    }
  }, 120_000);
});
