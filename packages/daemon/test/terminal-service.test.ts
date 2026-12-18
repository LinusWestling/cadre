import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { EventBus } from '../src/core/events.ts';
import { createLogger } from '../src/core/log.ts';
import { commandShell } from '../src/modules/terminal/command.ts';
import type { Pty, PtySpawnOptions } from '../src/modules/terminal/pty.ts';
import { TerminalService } from '../src/modules/terminal/service.ts';
import { tempDir } from './support/tmp.ts';

/** A PTY that records what the service does to it. */
function fakeSpawn() {
  const spawned: PtySpawnOptions[] = [];
  const writes: string[] = [];
  const resizes: Array<[number, number]> = [];
  const terminals: Array<{
    data?: (chunk: string) => void;
    exit?: (event: { exitCode: number | null }) => void;
    killed: boolean;
  }> = [];
  const spawn = (o: PtySpawnOptions): Pty => {
    spawned.push(o);
    const terminal: (typeof terminals)[number] = { killed: false };
    terminals.push(terminal);
    return {
      pid: 1,
      onData: (fn) => {
        terminal.data = fn;
      },
      onExit: (fn) => {
        terminal.exit = fn;
      },
      write: (d) => void writes.push(d),
      resize: (c, r) => void resizes.push([c, r]),
      kill: () => {
        terminal.killed = true;
      },
    };
  };
  return { spawn, spawned, writes, resizes, terminals };
}

describe('TerminalService: drawer shells', () => {
  it('starts the shell at the size the view measured and types nothing into it', async () => {
    const f = fakeSpawn();
    const terminals = new TerminalService(new EventBus(), createLogger('test', true), f.spawn);
    const repoPath = await tempDir();
    const info = await terminals.openShell({ repoId: 'r1', repoPath, cols: 187, rows: 14 });

    expect(f.spawned).toHaveLength(1);
    expect(f.spawned[0]).toMatchObject({ cols: 187, rows: 14, cwd: repoPath });
    expect(info).toMatchObject({ cols: 187, rows: 14, alive: true });
    // Regression: a Ctrl-L "to start clean" showed up as a literal ^L in a shell that was still starting.
    expect(f.writes).toEqual([]);
  });

  it('a resize to the size the PTY already has does not reach it; a real one does', async () => {
    const f = fakeSpawn();
    const terminals = new TerminalService(new EventBus(), createLogger('test', true), f.spawn);
    const info = await terminals.openShell({ repoId: 'r1', repoPath: await tempDir(), cols: 187, rows: 14 });

    terminals.resize(info.id, 187, 14); // the view reporting its size on mount
    expect(f.resizes).toEqual([]);

    terminals.resize(info.id, 160, 20);
    terminals.resize(info.id, 160, 20);
    expect(f.resizes).toEqual([[160, 20]]);
    expect(terminals.get(info.id)).toMatchObject({ cols: 160, rows: 20 });

    terminals.resize(info.id, 187, 14);
    expect(f.resizes).toEqual([
      [160, 20],
      [187, 14],
    ]);
  });
});

describe('TerminalService: setup commands', () => {
  it('publishes the process exit immediately and retains scrollback for a late subscriber', async () => {
    const f = fakeSpawn();
    const bus = new EventBus();
    const events: unknown[] = [];
    bus.onAny((topic, data) => events.push({ topic, data }));
    const terminals = new TerminalService(bus, createLogger('test', true), f.spawn);
    const info = await terminals.runCommand({
      repoId: 'r1',
      repoPath: await tempDir(),
      cols: 120,
      rows: 12,
      title: 'Sign in',
      key: 'sign-in',
      argv: ['fake-claude', 'auth', 'login'],
    });
    f.terminals[0]?.data?.('Sign-in refused');
    f.terminals[0]?.exit?.({ exitCode: 1 });
    expect(events.slice(-2)).toEqual([
      { topic: 'terminal.data', data: { terminalId: info.id, data: 'Sign-in refused' } },
      { topic: 'terminal.exit', data: { terminalId: info.id, exitCode: 1 } },
    ]);
    expect(terminals.snapshot(info.id)).toMatchObject({
      info: { alive: false, command: { exitCode: 1 } },
      data: 'Sign-in refused',
    });
    expect(f.writes).toEqual([]);
  });

  it('replaces its own command tab on retry and stops the running PTY on shutdown', async () => {
    const f = fakeSpawn();
    const terminals = new TerminalService(new EventBus(), createLogger('test', true), f.spawn);
    const o = { repoId: 'r1', repoPath: await tempDir(), cols: 120, rows: 12 };
    const command = { ...o, title: 'Sign in', key: 'sign-in', argv: ['fake-claude'] };
    const regular = await terminals.openShell(o);
    const first = await terminals.runCommand(command);
    const retry = await terminals.runCommand(command);
    expect(f.terminals[1]?.killed).toBe(true);
    f.terminals[1]?.exit?.({ exitCode: 1 });
    expect(terminals.get(first.id)).toBeUndefined();
    expect(terminals.list('r1')).toEqual([regular, retry]);
    terminals.stopAll();
    expect(f.terminals[2]?.killed).toBe(true);
    await expect(terminals.runCommand(command)).rejects.toThrow('shutting down');
  });

  it.skipIf(process.platform === 'win32')(
    'returns real command-not-found and failure statuses with literal argv',
    () => {
      // The quoting follows $SHELL (fish quotes differently) and the script runs in /bin/sh: pin a POSIX shell.
      const shell = process.env.SHELL;
      process.env.SHELL = '/bin/sh';
      try {
        expectRealStatuses();
      } finally {
        if (shell === undefined) delete process.env.SHELL;
        else process.env.SHELL = shell;
      }
    },
  );
});

/** A missing command exits 127 and a failing one keeps its status, with argv passed literally. */
function expectRealStatuses() {
  const missing = commandShell(['a-cadre-fixture-that-does-not-exist'], 'darwin');
  expect(
    spawnSync(
      '/bin/sh',
      missing.args.filter((arg) => arg !== '-l' && arg !== '-i'),
    ).status,
  ).toBe(127);
  const punctuation = "a'b  $HOME";
  const failed = commandShell(
    [process.execPath, '-e', 'console.log(process.argv[1]); process.exit(9)', punctuation],
    'darwin',
  );
  const result = spawnSync('/bin/sh', ['-c', failed.args.at(-1) ?? ''], { encoding: 'utf8' });
  expect(result.status).toBe(9);
  expect(result.stdout.trim()).toBe(punctuation);
}
