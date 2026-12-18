import type { TerminalInfo } from '@aieditor/shared';

export interface TerminalRunDetail {
  command: string[];
  cwd: string;
  title: string;
  key?: string | undefined;
  reveal: boolean;
  result?: Promise<TerminalInfo>;
}

/** A drawer acknowledges the request synchronously and returns the command's terminal or its launch error. */
export function runInTerminal(command: string[], cwd: string, title: string, key?: string, reveal = true) {
  const detail: TerminalRunDetail = { command, cwd, title, key, reveal };
  window.dispatchEvent(new CustomEvent('app:terminal-run', { detail }));
  return detail.result;
}

export function hideTerminal(): void {
  window.dispatchEvent(new Event('app:terminal-hide'));
}

export function showTerminal(id: string): void {
  window.dispatchEvent(new CustomEvent('app:terminal-show', { detail: id }));
}
