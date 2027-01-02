import type { GitOpResult, GitStatus } from '@aieditor/shared';
import { fileVersion } from '../../core/fileVersion.ts';
import { resolveOutsideGit } from '../../core/paths.ts';
import { fullStatus } from './checkoutStatus.ts';
import { type GitRunResult, runGit } from './runner.ts';

const NET_TIMEOUT_MS = 120_000;

export interface RepoRef {
  id: string;
  path: string;
}

export async function opResult(
  repo: RepoRef,
  r: GitRunResult,
  display?: string,
  undoPath?: string,
): Promise<GitOpResult> {
  // Capture before the slower status refresh. An unreadable file must not turn a successful discard into a failure.
  const undoVersion =
    undoPath && r.exitCode === 0
      ? await resolveOutsideGit(repo.path, undoPath)
          .then(fileVersion)
          .catch(() => undefined)
      : undefined;
  let status: GitStatus | undefined;
  try {
    status = await fullStatus(repo);
  } catch {}
  const out: GitOpResult = {
    ok: r.exitCode === 0,
    command: display ?? r.command,
    stdout: r.stdout.trimEnd(),
    stderr: r.stderr.trimEnd(),
    exitCode: r.exitCode,
  };
  if (undoVersion !== undefined) out.undoVersion = undoVersion;
  if (status) out.status = status;
  return out;
}

/** Run a git write command and return the visible result (never throws on a non-zero exit). */
export async function act(
  repo: RepoRef,
  args: string[],
  opts: { input?: string; net?: boolean; display?: string; undoPath?: string | undefined } = {},
): Promise<GitOpResult> {
  const run: Parameters<typeof runGit>[2] = {};
  if (opts.input !== undefined) run.input = opts.input;
  if (opts.net) run.signal = AbortSignal.timeout(NET_TIMEOUT_MS);
  let r: GitRunResult;
  try {
    r = await runGit(repo.path, args, run);
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    r = {
      stdout: '',
      stderr: timedOut ? `timed out after ${NET_TIMEOUT_MS / 1000} s` : String(e),
      exitCode: -1,
      command: `git ${args.join(' ')}`,
    };
  }
  return opResult(repo, r, opts.display, opts.undoPath);
}
