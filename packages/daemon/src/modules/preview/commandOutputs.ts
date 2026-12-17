import { opendir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ToolCall } from '@aieditor/shared';
import { isSkippedDir } from '../../core/paths.ts';
import { git } from '../git/runner.ts';
import { isPreviewable, kindOf } from './kinds.ts';

const SKIP_DIRS = new Set([
  'bower_components',
  'vendor',
  'dist',
  'build',
  'target',
  'venv',
  'coverage',
  '__pycache__',
]);
const MAX_DEPTH = 12;
const MAX_ENTRIES = 12_000;
const MAX_FILES = 3_000;
const CLOCK_TOLERANCE_MS = 250;

interface Command {
  call: ToolCall;
  start: number;
  end?: number;
  /** Still running, it was given a file another command may have made: look again if it does not complete. */
  claimed?: boolean;
}

/** `nested` collects the folders that are repositories of their own (submodules, clones). */
async function* walkOutputFiles(
  root: string,
  nested: Set<string>,
  signal: AbortSignal,
): AsyncGenerator<string> {
  let entries = 0;
  let files = 0;
  // Check the root and shallow folders first, even if a large subtree exhausts the budget.
  const dirs = [{ dir: '', depth: 0 }];
  for (const { dir, depth } of dirs) {
    if (signal.aborted) return;
    const handle = await opendir(path.join(root, dir)).catch(() => null);
    if (!handle) continue;
    for await (const entry of handle) {
      if (++entries > MAX_ENTRIES || files >= MAX_FILES || signal.aborted) return;
      if (entry.name === '.git' && dir) nested.add(dir);
      if (entry.name.startsWith('.')) continue;
      const rel = path.posix.join(dir, entry.name);
      const name = entry.name.toLowerCase();
      if (entry.isDirectory() && depth < MAX_DEPTH && !isSkippedDir(name) && !SKIP_DIRS.has(name)) {
        dirs.push({ dir: rel, depth: depth + 1 });
      } else if (entry.isFile() && isPreviewable(kindOf(rel))) {
        files++;
        yield rel;
      }
    }
  }
}

function includesTime(command: Command, at: number): boolean {
  return at >= command.start - CLOCK_TOLERANCE_MS && at <= (command.end ?? Infinity) + CLOCK_TOLERANCE_MS;
}

function mentionsFile(title: string, rel: string): boolean {
  const boundary = /[\s"'`=<>|;&()[\],]/;
  const command = title.replaceAll('\\', '/');
  for (const name of new Set([rel, path.posix.basename(rel)])) {
    let index = command.indexOf(name);
    while (index >= 0) {
      const before = command[index - 1];
      const after = command[index + name.length];
      // A repository-relative path can also appear with a ./ prefix or inside an absolute path.
      const pathPrefix = before === '/' && (name === rel || command.slice(index - 2, index) === './');
      if ((!before || boundary.test(before) || pathPrefix) && (!after || boundary.test(after))) return true;
      index = command.indexOf(name, index + name.length);
    }
  }
  return false;
}

// Plain Git housekeeping can restore dirty files too (for example, stash pop).
// A pipeline or compound command may produce its own files and still gets scanned.
const GIT_HOUSEKEEPING =
  /^(?:[a-z_]+\()?git(?:\s+(?:-c\s+(?:"[^"\n]*"|'[^'\n]*'|[^\s;|&<>"']+)|--[a-z-]+(?:=[^\s;|&<>]+)?|-p))*\s+(?:checkout|switch|pull|stash)\b[^;|&<>\n]*$/i;

async function changedFiles(
  root: string,
  paths: string[],
  folder: boolean,
  signal: AbortSignal,
): Promise<Set<string>> {
  if (folder || !paths.length) return new Set(paths);
  const status = await git(
    root,
    ['status', '--porcelain=v1', '-z', '-uno', '--no-renames', '--ignore-submodules=all'],
    { signal },
  );
  const dirty = new Set(status.split('\0').map((line) => line.slice(3)));
  const changed = new Set<string>();
  // Limit argv size and ask Git only about files in the time window. Ignored files are untracked here.
  for (let i = 0; i < paths.length; i += 32) {
    const batch = paths.slice(i, i + 32);
    const tracked = new Set(
      (
        await git(root, ['--literal-pathspecs', 'ls-files', '-z', '--cached', '--', ...batch], { signal })
      ).split('\0'),
    );
    for (const rel of batch) if (!tracked.has(rel) || dirty.has(rel)) changed.add(rel);
  }
  return changed;
}

/** The same for a checkout with other repositories in it: each file is asked of the one it belongs to. */
async function changedInOwnRepo(
  root: string,
  paths: string[],
  nested: ReadonlySet<string>,
  folder: boolean,
  signal: AbortSignal,
): Promise<Set<string>> {
  const byRepo = new Map<string, string[]>();
  for (const rel of paths) {
    let owner = path.posix.dirname(rel);
    while (owner !== '.' && !nested.has(owner)) owner = path.posix.dirname(owner);
    byRepo.set(owner, [...(byRepo.get(owner) ?? []), rel]);
  }
  const changed = new Set<string>();
  for (const [owner, files] of byRepo) {
    if (owner === '.') {
      for (const rel of await changedFiles(root, files, folder, signal)) changed.add(rel);
      continue;
    }
    const inside = files.map((rel) => path.posix.relative(owner, rel));
    // A broken repository in there does not keep the rest from showing.
    const own = await changedFiles(path.join(root, owner), inside, false, signal).catch(
      () => new Set<string>(),
    );
    for (const rel of own) changed.add(path.posix.join(owner, rel));
  }
  return changed;
}

interface CommandOutput {
  path: string;
  sessionId: string;
  at: number;
}

interface Checkout {
  folder: boolean;
  commands: Map<string, Command>;
  pending: Set<Command>;
  scan?: Promise<void>;
}

/** Coalesce completed commands and serialize scans within each checkout. */
export function commandOutputs(
  record: (outputs: CommandOutput[]) => Promise<void>,
  onError: (error: unknown) => void,
) {
  const checkouts = new Map<string, Checkout>();
  const stop = new AbortController();

  async function scan(root: string, checkout: Checkout): Promise<void> {
    while (checkout.pending.size && !stop.signal.aborted) {
      const completed = [...checkout.pending];
      checkout.pending.clear();
      try {
        const candidates = new Map<string, number>();
        const nested = new Set<string>();
        for await (const rel of walkOutputFiles(root, nested, stop.signal)) {
          const file = await stat(path.join(root, rel)).catch(() => null);
          if (file?.isFile() && completed.some((command) => includesTime(command, file.mtimeMs))) {
            candidates.set(rel, file.mtimeMs);
          }
        }
        const changed = await changedInOwnRepo(
          root,
          [...candidates.keys()],
          nested,
          checkout.folder,
          stop.signal,
        );
        const outputs: CommandOutput[] = [];
        for (const [rel, at] of candidates) {
          if (stop.signal.aborted) return;
          if (!changed.has(rel)) continue;
          const eligible = [...checkout.commands.values()].filter((command) => includesTime(command, at));
          const named = eligible.filter((command) => mentionsFile(command.call.title, rel));
          // Give a still-running command that names the path a chance to publish it on completion.
          const winner = (
            named.length ? named : eligible.filter((command) => command.end !== undefined)
          ).sort((a, b) => (b.end ?? Infinity) - (a.end ?? Infinity))[0];
          if (winner?.end !== undefined) {
            outputs.push({ path: path.join(root, rel), sessionId: winner.call.sessionId, at });
          } else if (winner) winner.claimed = true;
        }
        if (outputs.length && !stop.signal.aborted) await record(outputs);
      } catch (error) {
        if (!stop.signal.aborted) onError(error);
      }
    }
  }

  /** A command ended without a result, or its chat went: a file it was given goes to the others of that time. */
  function remove(root: string, checkout: Checkout, id: string): void {
    const gone = checkout.commands.get(id);
    if (!gone) return;
    checkout.commands.delete(id);
    checkout.pending.delete(gone);
    if (!gone.claimed) return;
    for (const other of checkout.commands.values())
      if (other.end !== undefined && other.end + CLOCK_TOLERANCE_MS >= gone.start)
        checkout.pending.add(other);
    schedule(root, checkout);
  }

  function schedule(root: string, checkout: Checkout): void {
    if (checkout.scan || !checkout.pending.size || stop.signal.aborted) return;
    checkout.scan = Promise.resolve()
      .then(() => scan(root, checkout))
      .finally(() => {
        checkout.scan = undefined;
        schedule(root, checkout);
      });
  }

  return {
    observe(root: string, folder: boolean, call: ToolCall): void {
      const start = Date.parse(call.startedAt);
      if (!Number.isFinite(start) || stop.signal.aborted || GIT_HOUSEKEEPING.test(call.title.trim())) return;
      const now = Date.now();
      const id = `${call.sessionId}:${call.id}`;
      const checkout = checkouts.get(root) ?? { folder, commands: new Map(), pending: new Set() };
      checkouts.set(root, checkout);
      // Keep short-lived history for overlapping calls, including consecutive completions during a scan.
      for (const [dir, state] of checkouts) {
        if (state.scan) continue;
        let cutoff = now - 60_000;
        for (const command of state.commands.values()) {
          if (command.end === undefined) cutoff = Math.min(cutoff, command.start - 2 * CLOCK_TOLERANCE_MS);
        }
        for (const [key, command] of state.commands) {
          if (command.end !== undefined && command.end < cutoff) {
            state.commands.delete(key);
          }
        }
        if (dir !== root && !state.scan && !state.commands.size) checkouts.delete(dir);
      }
      if (checkout.commands.get(id)?.end !== undefined) return;
      if (call.status !== 'completed') {
        if (call.status === 'pending' || call.status === 'running' || call.status === 'awaiting-permission')
          checkout.commands.set(id, { ...checkout.commands.get(id), call, start });
        else remove(root, checkout, id);
        return;
      }
      const end = Date.parse(call.endedAt ?? new Date(now).toISOString());
      if (!Number.isFinite(end) || end < start) return;
      const command = { call, start, end };
      checkout.commands.set(id, command);
      checkout.pending.add(command);
      schedule(root, checkout);
    },
    forget(sessionId: string): void {
      for (const [root, checkout] of checkouts)
        for (const [id, command] of [...checkout.commands])
          if (command.call.sessionId === sessionId) remove(root, checkout, id);
    },
    async stop(): Promise<void> {
      stop.abort();
      await Promise.all([...checkouts.values()].map((checkout) => checkout.scan));
      checkouts.clear();
    },
  };
}
