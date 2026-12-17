import { execFile } from 'node:child_process';
import { mkdir, open, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type AgentBackendInfo,
  CLAUDE_EFFORTS,
  type ExternalSession,
  type ModeMapping,
  type NativeAttention,
} from '@aieditor/shared';
import type { Logger } from '../../../core/log.ts';
import { ptyEnv, type spawnPty, type TerminalHost } from '../../terminal/index.ts';
import type {
  AgentBackend,
  BackendSession,
  BackendSink,
  BackendStartOptions,
  EffortInfo,
  LaunchSpec,
} from '../backend.ts';
import { deleteClaudeHistory } from './deleteHistory.ts';
import type { HookRouter } from './hooks.ts';
import { NativeSession, type NativeTiming } from './session.ts';
import { RELAY_SOURCE } from './settings.ts';
import { isSyntheticPrompt } from './transcript.ts';

/** ARCHITECTURE §5, claude-native row. */
export const CLAUDE_NATIVE_MODES: ModeMapping[] = [
  { mode: 'ask', native: 'default' },
  {
    mode: 'accept-edits',
    native: 'acceptEdits',
    note: 'Also auto-runs in-scope mkdir, rm, mv, cp, sed and similar',
  },
  { mode: 'plan', native: 'plan' },
  { mode: 'yolo', native: 'bypassPermissions' },
];

export interface ClaudeNativeOptions {
  terminals: TerminalHost;
  hooks: HookRouter;
  log: Logger;
  dataDir: string;
  baseUrl: () => string | null;
  /** W0's `resolveLaunch('claude-native')`: the real `claude` or the mock TUI. */
  resolveLaunch: () => LaunchSpec;
  spawn?: typeof spawnPty;
  timing?: Partial<NativeTiming>;
  /** Repo id of a session, for its terminal's `TerminalInfo.repoId`. */
  repoOf?: (sessionId: string) => string | undefined;
  /** `native.attention`: a terminal dialog to answer and/or a queued message. */
  onAttention?: (a: NativeAttention) => void;
}

/**
 * The `claude-native` backend (D22): subscription users run the real interactive `claude` in a
 * PTY and sign in inside Claude Code itself. The app never sees a token.
 */
export class ClaudeNativeBackend implements AgentBackend {
  /** `/model <alias>` through the gate (NativeSession.setModel). */
  readonly modelSwitch = true;
  /** Restart with `--resume --effort <level>` (NativeSession.setEffort). */
  readonly effortSwitch = true;
  readonly id = 'claude-native' as const;
  readonly modes = CLAUDE_NATIVE_MODES;
  readonly #o: ClaudeNativeOptions;
  readonly #sessions = new Map<string, NativeSession>();
  #relay: Promise<string> | null = null;

  constructor(o: ClaudeNativeOptions) {
    this.#o = o;
  }

  /** `claude --effort` levels (`claude --help`, 2.1.x); the default level depends on the model, so none is named. */
  effortInfo(): EffortInfo {
    return { efforts: CLAUDE_EFFORTS };
  }

  get stateDir(): string {
    return path.join(this.#o.dataDir, 'claude-native');
  }

  /** A deleted session: its settings files go with its CLI, this takes what a crash left of them. */
  async forget(sessionId: string): Promise<void> {
    await rm(path.join(this.stateDir, sessionId), { recursive: true, force: true }).catch(() => {});
  }

  deleteExternal(ids: string[], agents: string[]): Promise<string[]> {
    return deleteClaudeHistory(ids, agents);
  }

  session(sessionId: string): NativeSession | undefined {
    return this.#sessions.get(sessionId);
  }

  async probe(): Promise<AgentBackendInfo> {
    const base: AgentBackendInfo = {
      backend: 'claude-native',
      provider: 'claude',
      installed: false,
      login: { status: 'unknown', method: 'native' },
      modes: CLAUDE_NATIVE_MODES,
      capabilities: { nestedSubagents: true, resume: true, list: true, fork: false, hub: true },
    };
    let launch: LaunchSpec;
    try {
      launch = this.#o.resolveLaunch();
    } catch {
      return base;
    }
    // W0's resolver says when `claude` is not on PATH: skip the --version probe then.
    if ((launch as { installed?: boolean }).installed === false) return base;
    if (launch.mock) {
      return {
        ...base,
        installed: true,
        mock: true,
        version: 'mock',
        command: launch.command,
        login: { status: 'signed-in', method: 'native', plan: 'Mock' },
        loginCommand: [launch.command, ...launch.args, 'auth', 'login'],
      };
    }
    // Neither command starts a login. `auth status` prints JSON (exit 1 when signed out); only
    // loggedIn / authMethod / subscriptionType are read, never the email or org.
    const env = { ...ptyEnv(process.env), ...(launch.env ?? {}) };
    const run = (args: string[]) =>
      new Promise<string | null>((resolve) => {
        try {
          execFile(launch.command, [...launch.args, ...args], { timeout: 8000, env }, (err, stdout) =>
            resolve(stdout?.trim() ? stdout.trim() : err ? null : ''),
          );
        } catch {
          // Windows throws EINVAL at once for a .cmd/.bat the launcher could not unwrap.
          resolve(null);
        }
      });
    const [versionOut, authOut] = await Promise.all([run(['--version']), run(['auth', 'status', '--json'])]);
    const version = versionOut?.split(/\s+/)[0] || null;
    if (!version) return base;
    return {
      ...base,
      installed: true,
      version,
      command: launch.command,
      login: parseAuthStatus(authOut, version),
      loginCommand: [launch.command, ...launch.args, 'auth', 'login'],
    };
  }

  async start(opts: BackendStartOptions, sink: BackendSink): Promise<BackendSession> {
    const relayScript = await this.#relayScript();
    const s = new NativeSession(opts, sink, {
      terminals: this.#o.terminals,
      hooks: this.#o.hooks,
      log: this.#o.log,
      stateDir: this.stateDir,
      dataDir: this.#o.dataDir,
      relayScript,
      baseUrl: this.#o.baseUrl,
      launch: this.#o.resolveLaunch(),
      spawn: this.#o.spawn,
      timing: this.#o.timing,
      repoId: this.#o.repoOf?.(opts.sessionId),
      onClosed: () => {
        this.#sessions.delete(opts.sessionId);
        this.#o.onAttention?.({
          sessionId: opts.sessionId,
          terminalId: null,
          dialog: null,
          queued: null,
          transcript: 'ok',
        });
      },
      ...(this.#o.onAttention ? { onAttention: this.#o.onAttention } : {}),
    });
    this.#sessions.set(opts.sessionId, s);
    try {
      await s.launch();
    } catch (e) {
      await s.close();
      throw e;
    }
    return s;
  }

  /** `native.attention` for a view that mounts later; null when the session is not live. */
  async attention(sessionId: string): Promise<NativeAttention | null> {
    return (await this.#sessions.get(sessionId)?.attention()) ?? null;
  }

  /** Past CLI sessions for this checkout, from Claude's own project folder (read-only). */
  async listExternal(cwd: string): Promise<ExternalSession[]> {
    const root = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
    const dir = path.join(root, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
    const names = await readdir(dir).catch(() => [] as string[]);
    const out: ExternalSession[] = [];
    for (const name of names.filter((n) => n.endsWith('.jsonl'))) {
      const file = path.join(dir, name);
      const st = await stat(file).catch(() => null);
      if (!st) continue;
      out.push({
        externalId: name.slice(0, -'.jsonl'.length),
        backend: 'claude-native',
        title: (await firstPrompt(file)) ?? 'Claude session',
        updatedAt: st.mtime.toISOString(),
        cwd,
      });
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 50);
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.#sessions.values()].map((s) => s.close()));
  }

  #relayScript(): Promise<string> {
    this.#relay ??= (async () => {
      await mkdir(this.stateDir, { recursive: true, mode: 0o700 });
      const file = path.join(this.stateDir, 'hook-relay.mjs');
      await writeFile(file, RELAY_SOURCE, { mode: 0o600 });
      return file;
    })();
    return this.#relay;
  }
}

/** Title for "Resume a past CLI session": the first real user prompt in the first 64 KB. */
async function firstPrompt(file: string): Promise<string | null> {
  const fh = await open(file, 'r').catch(() => null);
  if (!fh) return null;
  try {
    const buf = Buffer.alloc(64 * 1024);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    for (const line of buf.subarray(0, bytesRead).toString('utf8').split('\n')) {
      try {
        const r = JSON.parse(line);
        const c = r?.type === 'user' ? r.message?.content : undefined;
        if (typeof c === 'string' && c.trim() && !isSyntheticPrompt(c)) return c.trim().slice(0, 80);
      } catch {
        /* partial or unknown line */
      }
    }
    return null;
  } finally {
    await fh.close();
  }
}

/**
 * Is `loginExpiresAt` the login's own end? Seen in 2.1.348: four weeks ahead after a login. In 2.1.318 it was
 * the access token's, which Claude renews by itself.
 */
function saysLoginExpiry(version: string | undefined): boolean {
  const [major = 0, minor = 0, patch = 0] = /^\d+\.\d+\.\d+$/.test(version ?? '')
    ? (version as string).split('.').map(Number)
    : [];
  return major * 1e8 + minor * 1e4 + patch >= 200_010_348;
}

/** `claude auth status --json` → login state. Anything unexpected stays `unknown`. */
export function parseAuthStatus(out: string | null, version?: string): AgentBackendInfo['login'] {
  const unknown: AgentBackendInfo['login'] = { status: 'unknown', method: 'native' };
  if (!out) return unknown;
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(out);
  } catch {
    return unknown;
  }
  if (typeof j.loggedIn !== 'boolean') return unknown;
  const method = j.authMethod === 'console' || j.authMethod === 'api-key' ? 'api-key' : 'native';
  if (!j.loggedIn) return { status: 'signed-out', method };
  const sub = typeof j.subscriptionType === 'string' && j.subscriptionType ? j.subscriptionType : '';
  const expires =
    method === 'native' && sub && saysLoginExpiry(version) && typeof j.loginExpiresAt === 'string'
      ? new Date(j.loginExpiresAt)
      : null;
  return {
    status: 'signed-in',
    method,
    ...(sub ? { plan: sub[0]?.toUpperCase() + sub.slice(1) } : {}),
    ...(expires && !Number.isNaN(expires.getTime()) ? { expiresAt: expires.toISOString() } : {}),
  };
}
