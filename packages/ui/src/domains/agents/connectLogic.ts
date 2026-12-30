import {
  type AgentBackendInfo,
  type BackendId,
  HARNESSES,
  harnessLogin,
  installArgv,
  installLine,
  PROVIDERS,
  type ProviderId,
  type TerminalInfo,
} from '@aieditor/shared';
import { desktop } from '../../state/desktop.ts';

/** What the person should do next for one backend. */
export type ConnectState = 'ok' | 'missing' | 'signed-out' | 'expired' | 'unknown' | 'no-cli-login';

// These CLIs can initialize successfully without exposing a sign-in check.
export const NO_LOGIN_CHECK: ReadonlySet<BackendId> = new Set([
  'gemini-cli-acp',
  'grok-acp',
  'muse-acp',
  'copilot-acp',
  'mistral-acp',
]);

export function loginUnconfirmed(info: AgentBackendInfo, ended: boolean) {
  return (
    ended &&
    info.installed &&
    !info.error &&
    info.login.status === 'unknown' &&
    NO_LOGIN_CHECK.has(info.backend)
  );
}

const windows = desktop?.platform === 'win32';
const BACKEND_IDS = Object.keys(HARNESSES) as BackendId[];
const perBackend = <T>(f: (id: BackendId) => T) =>
  Object.fromEntries(BACKEND_IDS.map((id) => [id, f(id)])) as Record<BackendId, T>;

/** What to run (or where to go) to get each backend, as one line (from the harness registry). */
export const INSTALL_BACKEND: Record<BackendId, string> = perBackend((id) => installLine(id, windows));

/** The install as argv for the terminal drawer; null where it is only a download page. */
export const INSTALL_ARGV: Record<BackendId, string[] | null> = perBackend(
  (id) => installArgv(id, windows) ?? null,
);

/** The provider's usual install: its first backend's (the Agent picker shows it). */
export const INSTALL: Record<ProviderId, string> = Object.fromEntries(
  (Object.keys(PROVIDERS) as ProviderId[]).map((p) => [
    p,
    INSTALL_BACKEND[PROVIDERS[p].backends[0] as BackendId],
  ]),
) as Record<ProviderId, string>;

/** Short backend names for the lists. */
export const BACKEND_NAME: Record<BackendId, string> = perBackend((id) => HARNESSES[id].name);

export function loginCommandFor(info: AgentBackendInfo | undefined): string[] | undefined {
  return info?.loginCommand ?? (info ? harnessLogin(info.backend) : undefined);
}

export function connectState(info: AgentBackendInfo | undefined): ConnectState {
  if (!info) return 'unknown';
  if (!info.installed) return 'missing';
  const s = info.login.status;
  if (s === 'signed-in') return 'ok';
  if (s !== 'unknown' && !loginCommandFor(info)) return 'no-cli-login';
  return s === 'signed-out' ? 'signed-out' : s === 'expired' ? 'expired' : 'unknown';
}

const METHOD: Record<string, string> = {
  'api-key': 'API key',
  subscription: 'subscription',
  native: 'subscription',
  enterprise: 'enterprise',
};

/** One honest line: "not installed", "not signed in", "signed in · subscription · Max". */
export function statusText(info: AgentBackendInfo | undefined): string {
  switch (connectState(info)) {
    case 'missing':
      return 'not installed';
    case 'signed-out':
      return 'installed, not signed in';
    case 'expired':
      return 'installed, login expired';
    case 'no-cli-login':
      return 'installed, no API key found';
    case 'unknown':
      return info ? 'installed, sign-in not confirmed' : 'not checked';
    default: {
      const l = info?.login;
      return ['signed in', l?.method ? METHOD[l.method] : undefined, l?.plan].filter(Boolean).join(' · ');
    }
  }
}

/** What a running install or sign-in is up to, for the row's buttons and its hint line. */
export type ConnectWait = {
  backend: BackendId;
  kind: 'install' | 'sign-in';
  /** No result after a while: say so and offer to try again (polling goes on until the 5-minute cap). */
  stalled?: boolean;
  error?: string;
  terminalId?: string;
  output?: string;
  started?: number;
  verifying?: boolean;
  stopping?: boolean;
  /** The project the command runs in: the drawer lists only that project's terminals. */
  repoId?: string | undefined;
};

type Attempt = Pick<ConnectWait, 'backend' | 'kind' | 'repoId'>;

/**
 * Whether a new attempt must close the previous one's terminal itself. The daemon replaces a terminal by key
 * only within one project, so a retry in another project would leave the old command running.
 */
export function closesPrevious(
  previous: (Attempt & { error?: string | undefined }) | undefined,
  next: Attempt,
) {
  if (!previous || previous.error) return false;
  return previous.backend !== next.backend || previous.kind !== next.kind || previous.repoId !== next.repoId;
}

/**
 * What a `terminal.snapshot` says about a setup command: a failed snapshot (`null`, e.g. while disconnected)
 * says nothing, so the watch goes on; only a terminal that is no longer alive has finished.
 */
export function snapshotOutcome(
  snapshot: { info: Pick<TerminalInfo, 'alive' | 'command'> } | null,
): { done: false } | { done: true; exitCode: number | null } {
  if (!snapshot || snapshot.info.alive) return { done: false };
  return { done: true, exitCode: snapshot.info.command?.exitCode ?? null };
}

/** After this long without a result, a waiting row says it is stuck and offers Try again. */
export const STALL_MS: Record<ConnectWait['kind'], number> = { install: 90_000, 'sign-in': 45_000 };

/** The line under a row while it waits: what is happening, and what to do if nothing does. */
export function connectHint(wait: Pick<ConnectWait, 'kind' | 'stalled'>, label: string): string {
  if (wait.kind === 'install')
    return wait.stalled
      ? `${label} is still not installed. Check the terminal below for an error, then try again.`
      : `Installing ${label} in the terminal below. This usually takes under a minute.`;
  return wait.stalled
    ? `Not signed in yet. If the terminal below shows an error, fix it and try again.`
    : `Finish signing in to ${label} in your browser. This updates by itself.`;
}

/** One line after Re-check all: how many agents are ready, need a sign-in, or are missing. */
export function checkSummary(list: AgentBackendInfo[]): string {
  const byProvider = new Map<ProviderId, ConnectState[]>();
  for (const a of list) byProvider.set(a.provider, [...(byProvider.get(a.provider) ?? []), connectState(a)]);
  let ready = 0;
  let signIn = 0;
  let missing = 0;
  for (const states of byProvider.values()) {
    if (states.includes('ok')) ready++;
    else if (states.every((x) => x === 'missing')) missing++;
    else signIn++;
  }
  const parts = [
    ready ? `${ready} ready` : '',
    signIn ? `${signIn} need${signIn === 1 ? 's' : ''} a sign-in` : '',
    missing ? `${missing} not installed` : '',
  ].filter(Boolean);
  return parts.length ? `Checked: ${parts.join(' · ')}` : 'Checked: no agents found';
}

/** The effect is chosen from the command status, never from installer output alone. */
export function commandFailure(kind: ConnectWait['kind'], code: number | null, output: string): string {
  if (code === null || code === 130) return kind === 'install' ? 'Installation stopped.' : 'Sign-in stopped.';
  const result = `The ${kind} command exited with code ${code}.`;
  if (code === 127 || /command not found|not recognized as the name/i.test(output))
    return `${result} A required command is missing. ${kind === 'install' ? 'For an npm install, install Node.js and ensure npm is on your PATH.' : 'Check that the agent CLI is on your PATH.'}`;
  if (/EACCES|permission denied/i.test(output))
    return `${result} The install location is not writable. Use a Node version manager or a user-owned npm prefix, then retry.`;
  if (
    /ENOTFOUND|EAI_AGAIN|ENETUNREACH|ETIMEDOUT|ECONNRESET|ECONNREFUSED|could not resolve|offline/i.test(
      output,
    )
  )
    return `${result} Check your internet connection and any proxy or registry settings, then retry.`;
  return `${result} Open the terminal for details, then try again.`;
}

export function installScope(backend: BackendId): string {
  const argv = INSTALL_ARGV[backend];
  if (argv?.[0] === 'uv') return 'This installs Vibe with uv. Install uv first if it is missing.';
  return argv?.[0] === 'npm' && argv.includes('-g')
    ? 'npm installs the CLI globally in your configured npm location.'
    : 'This runs the provider’s installer on this computer.';
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: PTY escape sequences and control characters
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: preserve line breaks but strip other control codes
const CONTROLS = /[\x00-\x09\x0b-\x1f\x7f]/g;

/** A short plain-text tail for the inline status, leaving the full PTY scrollback in the drawer. */
export function commandTail(output: string): string {
  return output
    .replace(ESCAPES, '')
    .replace(/\r\n?/g, '\n')
    .replace(CONTROLS, '')
    .trimEnd()
    .split('\n')
    .slice(-5)
    .join('\n');
}
