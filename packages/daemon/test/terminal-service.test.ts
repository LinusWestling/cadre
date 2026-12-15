import { describe, expect, it } from 'vitest';
import { EventBus } from '../src/core/events.ts';
import { createLogger } from '../src/core/log.ts';
import type { Pty, PtySpawnOptions } from '../src/modules/terminal/pty.ts';
import { TerminalService } from '../src/modules/terminal/service.ts';
import { tempDir } from './support/tmp.ts';

/** A PTY that records what the service does to it. */
function fakeSpawn() {
  const spawned: PtySpawnOptions[] = [];
  const writes: string[] = [];
  const resizes: Array<[number, number]> = [];
  const spawn = (o: PtySpawnOptions): Pty => {
    spawned.push(o);
    return {
      pid: 1,
      onData: () => {},
      onExit: () => {},
      write: (d) => void writes.push(d),
      resize: (c, r) => void resizes.push([c, r]),
      kill: () => {},
    };
  };
  return { spawn, spawned, writes, resizes };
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
