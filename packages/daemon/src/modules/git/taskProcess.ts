import { spawn } from 'node:child_process';
import { APP_ENV_PREFIX } from '@aieditor/shared';

const windows = process.platform === 'win32';

/** No interactive prompts, inherited desktop tokens, shell interpolation or unbounded logs.
 * On Windows npm is a .cmd shim. Only the fixed check names reach cmd.exe. */
export function taskProcess(
  cwd: string,
  command: 'npm' | 'gh',
  args: string[],
  signal: AbortSignal,
  onOutput?: (chunk: string) => void,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith(`${APP_ENV_PREFIX}_`)),
  );
  const shim = windows && command === 'npm';
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let stopped = '';
    const finish = (code: number) => resolve({ code, stdout, stderr: stopped || stderr });
    if (signal.aborted) {
      stopped = 'Cancelled';
      return finish(-1);
    }
    const child = spawn(
      shim ? (env.ComSpec ?? 'cmd.exe') : command,
      shim ? ['/d', '/s', '/c', 'npm', ...args] : args,
      {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: !windows,
        env: {
          ...env,
          CI: 'true',
          NO_COLOR: '1',
          GIT_TERMINAL_PROMPT: '0',
          GH_PROMPT_DISABLED: '1',
          GH_NO_UPDATE_NOTIFIER: '1',
          NoDefaultCurrentDirectoryInExePath: '1',
        },
      },
    );
    const killGroup = () => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
    };
    // A background script can outlive npm and even hold its pipes open, delaying 'close'.
    if (!windows) child.once('exit', killGroup);
    const abort = () => {
      stopped = signal.aborted ? 'Cancelled' : 'Timed out';
      if (!child.pid) return;
      if (windows) {
        const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
        killer.on('error', () => child.kill());
      } else {
        killGroup();
      }
    };
    const timer = setTimeout(abort, command === 'gh' ? 45_000 : 600_000);
    signal.addEventListener('abort', abort, { once: true });
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      stdout = (stdout + text).slice(-200_000);
      onOutput?.(text);
    });
    child.stderr.setEncoding('utf8').on('data', (text: string) => {
      stderr = (stderr + text).slice(-16_000);
      onOutput?.(text);
    });
    child.on('error', (e: NodeJS.ErrnoException) => {
      stderr =
        e.code === 'ENOENT'
          ? `${command} was not found. Install ${command === 'gh' ? 'GitHub CLI' : 'npm'} and try again.`
          : e.message;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      finish(stopped ? -1 : (code ?? -1));
    });
  });
}
