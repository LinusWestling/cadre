import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';

/** Minimal structured logger. Never log tokens, prompts or file contents. */
export interface Logger {
  info(msg: string, extra?: Record<string, unknown>): void;
  warn(msg: string, extra?: Record<string, unknown>): void;
  error(msg: string, extra?: Record<string, unknown>): void;
  child(scope: string): Logger;
}

/** Past this size the log file becomes `<file>.1` (one old file is kept). */
export const LOG_FILE_MAX = 2_000_000;

/** `<dataDir>/logs/daemon.log`: what the daemon said, kept so a stop or a crash can be explained afterwards. */
export const daemonLogFile = (dataDir: string) => path.join(dataDir, 'logs', 'daemon.log');

/** Append one line; a log must never break what it reports on. */
function toFile(file: string, line: string): void {
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    try {
      if (statSync(file).size > LOG_FILE_MAX) renameSync(file, `${file}.1`);
    } catch {
      // no file yet
    }
    appendFileSync(file, `${line}\n`, { mode: 0o600 });
  } catch {
    // disk full, folder gone: the console line is all there is
  }
}

/** An error (or whatever was thrown) as loggable fields; the stack is cut short. */
export function describeError(e: unknown): Record<string, unknown> {
  if (e instanceof Error)
    return { error: `${e.name}: ${e.message}`, ...(e.stack ? { stack: e.stack.slice(0, 2000) } : {}) };
  return { error: String(e).slice(0, 2000) };
}

/** `file`: every line is also appended there (child loggers too), `quiet` or not. */
export function createLogger(scope = 'daemon', quiet = false, file?: string): Logger {
  const out = (level: string, msg: string, extra?: Record<string, unknown>) => {
    const line = `[${new Date().toISOString()}] ${level} ${scope}: ${msg}${extra ? ` ${JSON.stringify(extra)}` : ''}`;
    if (file) toFile(file, line);
    if (quiet && level === 'info') return;
    (level === 'error' ? console.error : console.log)(line);
  };
  return {
    info: (m, e) => out('info', m, e),
    warn: (m, e) => out('warn', m, e),
    error: (m, e) => out('error', m, e),
    child: (s) => createLogger(`${scope}/${s}`, quiet, file),
  };
}
