import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BACKEND_PROVIDER, type BackendId, envVar, HARNESSES } from '@aieditor/shared';
import { isPackaged } from '../../core/config.ts';
import type { LaunchSpec } from './backend.ts';
import { agentEnv } from './env.ts';

/**
 * The one place a CLI's command line is decided (ARCHITECTURE §7.3). Backends (W2 ACP, W3 native)
 * always launch through this, so mock and real share every other line of code.
 *
 * - Real mode: the settings override (`settings.backends[id].command`), else the CLI on PATH,
 *   with the flags the research calls for (`--hide-claude-auth`, `agy acp`, `kimi acp`, …).
 * - Mock mode (`<PREFIX>_MOCK_AGENTS=1`, dev/QA only): `node <mock-agent> acp --as <provider>
 *   --backend <id>`, and `… claude-tui` for claude-native. Refused in a packaged build.
 */

/** Real launch per backend: command on PATH plus its fixed args (from the harness registry). */
export const REAL_LAUNCH: Record<BackendId, { command: string; args: string[] }> = Object.fromEntries(
  Object.entries(HARNESSES).map(([id, h]) => [id, h.launch]),
) as Record<BackendId, { command: string; args: string[] }>;

export interface ResolvedLaunch extends LaunchSpec {
  /** False when the real CLI was not found (agents.list shows "not installed"). Mocks are always installed. */
  installed: boolean;
  source: 'mock' | 'settings' | 'path' | 'missing';
}

export interface ResolveOptions {
  env?: NodeJS.ProcessEnv;
  /** `settings.backends[id].command`: a path or a command name, optionally with args. */
  commandOverride?: string;
  /** True in a packaged release build. Default: detected (asar path, `<PREFIX>_PACKAGED=1`). */
  packaged?: boolean;
  /** Mock agent entry; tests override it. */
  mockEntry?: string;
}

export class MockAgentsRefused extends Error {}

const here = path.dirname(fileURLToPath(import.meta.url));
/** packages/daemon/{src,dist}/modules/agents → packages/mock-agent/src/cli.ts */
export const MOCK_AGENT_ENTRY = path.resolve(here, '../../../../mock-agent/src/cli.ts');

export function mockAgentsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[envVar('MOCK_AGENTS')] === '1';
}

export function resolveLaunch(backend: BackendId, opts: ResolveOptions = {}): ResolvedLaunch {
  const env = opts.env ?? process.env;
  if (mockAgentsEnabled(env)) return mockLaunch(backend, env, opts);
  if (opts.commandOverride?.trim()) {
    const [command, ...args] = splitCommand(opts.commandOverride.trim());
    const found = findOnPath(command ?? '', env);
    return withShim(
      {
        command: found ?? command ?? '',
        args: args.length > 0 ? args : REAL_LAUNCH[backend].args,
        mock: false,
        installed: found !== null,
        source: 'settings',
      },
      env,
    );
  }
  const real = REAL_LAUNCH[backend];
  const found = findOnPath(real.command, env) ?? findInBinDirs(backend, env);
  return withShim(
    {
      command: found ?? real.command,
      args: [...real.args],
      mock: false,
      installed: found !== null,
      source: found ? 'path' : 'missing',
    },
    env,
  );
}

/** `claude -p /usage`: a local command of the CLI. No model call, no tokens, no saved session, no user hooks. */
const CLAUDE_USAGE_ARGS = [
  '-p',
  '/usage',
  '--output-format',
  'json',
  '--no-session-persistence',
  '--strict-mcp-config',
  '--setting-sources=',
];

/**
 * The command that reports an account's plan limits (usage module). Codex: the `codex` CLI itself,
 * not the ACP adapter. Claude, Kimi and MiniMax reuse the session binary and its settings override.
 * Null in mock mode: the mock has no account.
 */
export function resolveAccountLaunch(
  provider: 'claude' | 'codex' | 'kimi' | 'minimax',
  commandOverride?: string,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedLaunch | null {
  if (mockAgentsEnabled(env)) return null;
  const base = agentEnv(env);
  if (provider === 'claude') {
    const launch = resolveLaunch('claude-native', { env, ...(commandOverride ? { commandOverride } : {}) });
    return { ...launch, args: [...launch.args, ...CLAUDE_USAGE_ARGS], env: { ...base, ...launch.env } };
  }
  if (provider !== 'codex') {
    const backend = provider === 'kimi' ? 'kimi-acp' : 'minimax-acp';
    const launch = resolveLaunch(backend, { env, ...(commandOverride ? { commandOverride } : {}) });
    const args = [...launch.args];
    const acp = args.findIndex((arg, i) => arg === 'acp' && args[i - 1] !== '--profile');
    if (acp >= 0) args.splice(acp, 1);
    args.push(...(provider === 'kimi' ? ['web', '--json', '--port', '0'] : ['/usage']));
    return { ...launch, args, env: { ...base, ...launch.env } };
  }
  const found = findOnPath('codex', env);
  return withShim(
    {
      command: found ?? 'codex',
      args: ['app-server'],
      env: base,
      mock: false,
      installed: found !== null,
      source: found ? 'path' : 'missing',
    },
    env,
  );
}

/**
 * The command that erases one conversation, its id appended, for a CLI whose ACP `session/delete` does not:
 * codex-acp only archives it (2.14.0). Null in mock mode (the mock's own `session/delete` will do) and for the others.
 */
export function resolveDeleteLaunch(
  backend: BackendId,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedLaunch | null {
  if (backend !== 'codex-acp' || mockAgentsEnabled(env)) return null;
  const launch = resolveAccountLaunch('codex', undefined, env);
  return (
    launch && { ...launch, args: [...launch.args.filter((a) => a !== 'app-server'), 'delete', '--force'] }
  );
}

/** Another command of the same product (`codex` next to `codex-acp`), by its name on PATH. */
export function resolveArgv(argv: string[], env: NodeJS.ProcessEnv = process.env): ResolvedLaunch {
  const [command = '', ...args] = argv;
  const found = findOnPath(command, env);
  return withShim(
    {
      command: found ?? command,
      args,
      mock: false,
      installed: found !== null,
      source: found ? 'path' : 'missing',
    },
    env,
  );
}

/** The binary in a folder its installer uses that may not be on PATH (Antigravity: ~/.local/bin). */
function findInBinDirs(backend: BackendId, env: NodeJS.ProcessEnv): string | null {
  const home = env.HOME ?? env.USERPROFILE;
  const dirs = HARNESSES[backend].binDirs ?? [];
  if (!home || dirs.length === 0) return null;
  const pathEnv = dirs.map((d) => path.join(home, d)).join(path.delimiter);
  return findOnPath(REAL_LAUNCH[backend].command, { ...env, PATH: pathEnv, Path: pathEnv });
}

/**
 * Windows: npm, pnpm and yarn install CLIs as `.cmd` wrappers, and Node refuses to run a
 * `.cmd`/`.bat` with `spawn`/`execFile` (EINVAL since the 2024 BatBadBut fix). Launch the
 * program the wrapper points at instead, so `--version` probes and ACP spawns work.
 */
function withShim(launch: ResolvedLaunch, env: NodeJS.ProcessEnv): ResolvedLaunch {
  if (process.platform !== 'win32' || !launch.installed) return launch;
  const target = unwrapCmdShim(launch.command, env);
  if (!target) return launch;
  return {
    ...launch,
    command: target.command,
    args: [...target.args, ...launch.args],
    ...(target.env ? { env: { ...(launch.env ?? {}), ...target.env } } : {}),
  };
}

/**
 * Read an npm-style `.cmd` wrapper and return what it really runs: the `.exe` it calls, or Node
 * with the script it calls. Null when the file is not a wrapper this understands.
 */
export function unwrapCmdShim(
  file: string,
  env: NodeJS.ProcessEnv = process.env,
): { command: string; args: string[]; env?: Record<string, string> } | null {
  if (!/\.(cmd|bat)$/i.test(file)) return null;
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const dir = path.dirname(file);
  const expand = (s: string) =>
    path.normalize(s.replace(/%~?dp0%?[\\/]?/gi, `${dir}/`).replace(/[\\/]/g, path.sep));
  // The line that forwards the arguments (`%*`) holds the target; quoted tokens are its parts.
  const line = text.split(/\r?\n/).findLast((l) => l.includes('%*') && /%~?dp0/i.test(l));
  if (!line) return null;
  const tokens = [...line.matchAll(/"([^"]*)"/g)].map((m) => m[1] ?? '');
  const targetTok = tokens.findLast((t) => /%~?dp0/i.test(t));
  if (!targetTok) return null;
  const target = expand(targetTok);
  if (!existsSync(target)) return null;
  if (/\.(exe|com)$/i.test(target)) return { command: target, args: [] };
  if (/\.[cm]?js$/i.test(target)) {
    const local = path.join(dir, 'node.exe');
    if (existsSync(local)) return { command: local, args: [target] };
    const node = nodeBinary(env);
    return {
      command: node.command,
      args: [...node.args, target],
      ...(node.env.ELECTRON_RUN_AS_NODE ? { env: node.env } : {}),
    };
  }
  return null;
}

function mockLaunch(backend: BackendId, env: NodeJS.ProcessEnv, opts: ResolveOptions): ResolvedLaunch {
  const entry = opts.mockEntry ?? MOCK_AGENT_ENTRY;
  if (opts.packaged ?? isPackaged(env))
    throw new MockAgentsRefused(`${envVar('MOCK_AGENTS')} is not allowed in a packaged build`);
  if (!existsSync(entry))
    throw new MockAgentsRefused(`mock agent not found at ${entry} (not a dev checkout)`);
  const node = nodeBinary(env);
  const args = [...node.args, '--conditions=development', entry];
  if (backend === 'claude-native') args.push('claude-tui');
  else args.push('acp', '--as', BACKEND_PROVIDER[backend], '--backend', backend);
  return {
    command: node.command,
    args,
    env: { ...node.env, MOCK_SPEED: env.MOCK_SPEED ?? '1' },
    mock: true,
    installed: true,
    source: 'mock',
  };
}

/**
 * Plain Node for the mock (Node >= 24 strips the TS types). Inside Electron's utility process
 * `process.execPath` is Electron itself, so prefer `node` from PATH and fall back to
 * Electron-as-Node.
 */
function nodeBinary(env: NodeJS.ProcessEnv): {
  command: string;
  args: string[];
  env: Record<string, string>;
} {
  if (!process.versions.electron) return { command: process.execPath, args: [], env: {} };
  const node = findOnPath('node', env);
  if (node) return { command: node, args: [], env: {} };
  return { command: process.execPath, args: [], env: { ELECTRON_RUN_AS_NODE: '1' } };
}

/** Split a settings command like `"/opt/my cli/kimi" acp` into argv (quotes only, no shell). */
export function splitCommand(s: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null = re.exec(s);
  while (m) {
    out.push(m[1] ?? m[2] ?? m[3] ?? '');
    m = re.exec(s);
  }
  return out;
}

/** Absolute path of a command (or the path itself if it is one and exists), else null. */
export function findOnPath(command: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!command) return null;
  const isFile = (p: string) => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  };
  if (command.includes('/') || command.includes('\\')) return isFile(command) ? path.resolve(command) : null;
  const win = process.platform === 'win32';
  const exts = win ? (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean) : [''];
  for (const dir of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, command + ext);
      if (isFile(p)) return p;
    }
  }
  return null;
}

/** Resolve with the user's command override from settings, and with the API key the daemon keeps for the CLI. */
export function launcherFor(
  settings: { get(): { backends: Partial<Record<BackendId, { command?: string }>> } },
  keyEnv?: (backend: BackendId) => Record<string, string> | null,
) {
  return (backend: BackendId): ResolvedLaunch => {
    const override = settings.get().backends[backend]?.command;
    const launch = resolveLaunch(backend, override ? { commandOverride: override } : {});
    const key = keyEnv?.(backend);
    return key ? { ...launch, env: { ...launch.env, ...key }, keyed: true } : launch;
  };
}
