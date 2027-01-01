import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { TerminalInfo } from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import type { EventBus } from '../../core/events.ts';
import type { Logger } from '../../core/log.ts';
import { git } from '../git/runner.ts';
import { commandShell } from './command.ts';
import { defaultShell, type Pty, ptyEnv, spawnPty } from './pty.ts';

/** Scrollback kept per terminal for `terminal.snapshot` (re-mounted views repaint from it). */
const SCROLLBACK_CHARS = 256 * 1024;
/** PTY output is coalesced into one `terminal.data` event per tick to spare the socket. */
const FLUSH_MS = 8;

interface Entry {
  info: TerminalInfo;
  pty: Pty;
  buffer: string;
  pendingOut: string;
  timer: NodeJS.Timeout | null;
  /** Native session PTYs: told about every desktop keystroke (input gate, rule 1 "typing"). */
  onUserInput?: (data: string) => void;
  onResize?: (cols: number, rows: number) => void;
  commandKey?: string;
}

interface ShellOptions {
  repoId: string;
  repoPath: string;
  cwd?: string | undefined;
  cols: number;
  rows: number;
}

export interface AdoptOptions {
  sessionId: string;
  repoId: string;
  cwd: string;
  title: string;
  cols: number;
  rows: number;
  onUserInput: (data: string) => void;
  onResize?: (cols: number, rows: number) => void;
}

/**
 * Every PTY the daemon owns (D15: desktop only): drawer shells, one or more per checkout, and the
 * PTYs of Claude native sessions, which the claude-native backend hands over with `adopt` so the
 * embedded terminal view uses the same `terminal.*` methods and events.
 */
export class TerminalService {
  readonly #entries = new Map<string, Entry>();
  readonly #bus: EventBus;
  readonly #log: Logger;
  readonly #spawn: typeof spawnPty;
  #stopping = false;

  constructor(bus: EventBus, log: Logger, spawn: typeof spawnPty = spawnPty) {
    this.#bus = bus;
    this.#log = log;
    this.#spawn = spawn;
  }

  list(repoId?: string, key?: string): TerminalInfo[] {
    return [...this.#entries.values()]
      .filter((entry) => (!repoId || entry.info.repoId === repoId) && (!key || entry.commandKey === key))
      .map((entry) => entry.info);
  }

  get(id: string): TerminalInfo | undefined {
    return this.#entries.get(id)?.info;
  }

  /** A drawer shell in the repo's checkout or one of its linked worktrees. */
  openShell(o: ShellOptions): Promise<TerminalInfo> {
    return this.#open(o, defaultShell());
  }

  /** A command is the foreground PTY process. Retain its output and replace its tab on retry. */
  runCommand(
    o: ShellOptions & { argv: string[]; title: string; key?: string | undefined },
  ): Promise<TerminalInfo> {
    return this.#open(o, commandShell(o.argv), o);
  }

  async #open(
    o: ShellOptions,
    shell: ReturnType<typeof defaultShell>,
    command?: { title: string; key?: string | undefined },
  ): Promise<TerminalInfo> {
    const cwd = o.cwd ? await checkoutOf(o.repoPath, o.cwd) : o.repoPath;
    if (this.#stopping) fail('conflict', 'The terminal is shutting down');
    const pty = this.#spawn({
      command: shell.command,
      args: shell.args,
      cwd,
      env: ptyEnv(process.env),
      cols: o.cols,
      rows: o.rows,
    });
    const previous =
      command?.key &&
      [...this.#entries.values()].find((e) => e.commandKey === command.key && e.info.repoId === o.repoId);
    if (previous) this.#kill(previous);
    const info: TerminalInfo = {
      id: randomUUID(),
      repoId: o.repoId,
      cwd,
      title: command?.title ?? path.basename(cwd),
      cols: o.cols,
      rows: o.rows,
      alive: true,
      ...(command ? { command: {} } : {}),
    };
    this.#track(info, pty, undefined, '', command?.key);
    return info;
  }

  /** Register a PTY someone else spawned (Claude native). Re-adopting the same id swaps the PTY. */
  adopt(pty: Pty, o: AdoptOptions, id: string = randomUUID()): TerminalInfo {
    const old = this.#entries.get(id);
    if (old) this.#entries.delete(id);
    const info: TerminalInfo = {
      id,
      repoId: o.repoId,
      cwd: o.cwd,
      title: o.title,
      cols: o.cols,
      rows: o.rows,
      alive: true,
      sessionId: o.sessionId,
    };
    this.#track(info, pty, o.onUserInput, old?.buffer);
    const e = this.#entries.get(id);
    if (e) e.onResize = o.onResize;
    return info;
  }

  /** Desktop keystrokes (terminal.write). Raw on purpose: this is the user's own keyboard. */
  write(id: string, data: string): void {
    const e = this.#require(id);
    if (!e.info.alive) fail('conflict', 'This terminal has exited');
    e.onUserInput?.(data);
    e.pty.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const e = this.#require(id);
    if (!e.info.alive) return;
    // A view reports its size when it mounts. The drawer opens a shell at that very size, and a resize
    // to the size it already has must not reach the PTY: ConPTY repaints the screen for it.
    if (cols === e.info.cols && rows === e.info.rows) return;
    e.pty.resize(cols, rows);
    e.info = { ...e.info, cols, rows };
    e.onResize?.(cols, rows);
  }

  snapshot(id: string): { info: TerminalInfo; data: string } {
    const e = this.#require(id);
    this.#flush(e);
    return { info: e.info, data: e.buffer };
  }

  /** The drawer's close button. A native session's PTY is closed by closing the session. */
  close(id: string): void {
    const e = this.#require(id);
    if (e.info.sessionId) fail('bad_request', 'This terminal belongs to an agent session; close the session');
    this.#kill(e);
  }

  /** Native backend: drop a session's PTY. */
  release(id: string): void {
    const e = this.#entries.get(id);
    if (e) this.#kill(e);
  }

  stopAll(): void {
    this.#stopping = true;
    for (const e of [...this.#entries.values()]) this.#kill(e);
  }

  #track(
    info: TerminalInfo,
    pty: Pty,
    onUserInput?: (d: string) => void,
    buffer = '',
    commandKey?: string,
  ): void {
    const e: Entry = { info, pty, buffer, pendingOut: '', timer: null, onUserInput };
    if (commandKey) e.commandKey = commandKey;
    this.#entries.set(info.id, e);
    pty.onData((d) => {
      if (this.#entries.get(info.id) !== e) return;
      e.buffer = (e.buffer + d).slice(-SCROLLBACK_CHARS);
      e.pendingOut += d;
      e.timer ??= setTimeout(() => this.#flush(e), FLUSH_MS);
    });
    pty.onExit(({ exitCode, signal }) => {
      if (this.#entries.get(info.id) !== e) return;
      this.#flush(e);
      const code = signal && exitCode === 0 ? 128 + signal : exitCode;
      e.info = { ...e.info, alive: false, ...(info.command ? { command: { exitCode: code } } : {}) };
      this.#bus.emit('terminal.exit', { terminalId: info.id, exitCode: code });
      // Drawer shells disappear when they exit; session terminals stay until the session closes.
      if (!info.sessionId && !info.command) this.#entries.delete(info.id);
    });
    this.#bus.emit('terminal.opened', info);
    this.#log.info('terminal opened', { id: info.id, session: info.sessionId ?? null });
  }

  #flush(e: Entry): void {
    if (e.timer) clearTimeout(e.timer);
    e.timer = null;
    if (!e.pendingOut) return;
    const data = e.pendingOut;
    e.pendingOut = '';
    this.#bus.emit('terminal.data', { terminalId: e.info.id, data });
  }

  #kill(e: Entry): void {
    this.#flush(e);
    this.#entries.delete(e.info.id);
    if (e.info.alive) e.pty.kill();
    this.#bus.emit('terminal.exit', { terminalId: e.info.id, exitCode: null });
  }

  #require(id: string): Entry {
    return this.#entries.get(id) ?? fail('not_found', 'No such terminal');
  }
}

/**
 * A client-supplied cwd must be the repo's checkout or one of its linked worktrees (never an
 * arbitrary folder: `repoId` is the only thing a client names).
 */
export async function checkoutOf(repoPath: string, cwd: string): Promise<string> {
  const want = await realpath(cwd).catch(() => fail('bad_request', 'No such folder'));
  const out = await git(repoPath, ['worktree', 'list', '--porcelain']).catch(() => '');
  const trees = out
    .split('\n')
    .filter((l) => l.startsWith('worktree '))
    .map((l) => l.slice('worktree '.length));
  for (const t of [repoPath, ...trees]) {
    const real = await realpath(t).catch(() => null);
    if (real && real === want) return real;
  }
  return fail('forbidden', 'The terminal can only open in this repository or its worktrees');
}
