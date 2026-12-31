import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type AgentBackendInfo,
  APP_NAME,
  BACKEND_PROVIDER,
  type ExternalSession,
  HARNESSES,
  harnessArgv,
  harnessLogin,
  type LoginStatus,
  type ModelOption,
} from '@aieditor/shared';
import type { Logger } from '../../../core/log.ts';
import type {
  AgentBackend,
  BackendSession,
  BackendSink,
  BackendStartOptions,
  EffortInfo,
  LaunchSpec,
} from '../backend.ts';
import { agentEnv } from '../env.ts';
import { classify, classifyStartError } from './errors.ts';
import { EFFORT_RANK, readEfforts, readModels } from './options.ts';
import { AgentProcess, withTimeout } from './process.ts';
import { type AcpProfile, nativeMode } from './profiles.ts';
import { AcpSession, UnavailableResumeModel } from './session.ts';
import type { AcpAuthMethod, AcpAuthStatus, AcpInitializeResult, AcpSessionSetup } from './types.ts';

export { classify } from './errors.ts';
export { sys } from './items.ts';
export { nearestEffort, readEfforts, readModels } from './options.ts';
export { AcpSession } from './session.ts';

export interface AcpDeps {
  resolveLaunch: (backend: AcpProfile['backend']) => LaunchSpec | Promise<LaunchSpec>;
  /** A command that erases one conversation (its id is appended), when the CLI's `session/delete` does not. */
  resolveDelete?: () => LaunchSpec | null;
  /** After that command failed: does the CLI still have the conversation? */
  hasSession?: (id: string) => Promise<boolean>;
  log: Logger;
  appVersion: string;
  /** ms; tests shorten it. */
  timeouts?: {
    initialize?: number;
    kill?: number /** Wait for a pushed auth/status_update after an "unknown". */;
    authSettle?: number;
  };
  /** Env for probe / list processes (sessions get theirs from the registry). Default: ours minus CLAUDE*. */
  env?: () => Record<string, string>;
}

/** What CLIs answer when the conversation to delete does not exist (any more). */
const ALREADY_GONE = /not found|no such|no saved session|unknown session|does not exist/i;

const authToLogin = (s: AcpAuthStatus | null): LoginStatus => {
  if (!s) return 'unknown';
  if (s.state === 'authenticated' || s.state === 'not_required') return 'signed-in';
  if (s.state === 'unauthenticated') return 'signed-out';
  return 'unknown';
};

const definite = (s: AcpAuthStatus | null | undefined): s is AcpAuthStatus =>
  !!s && (s.state === 'authenticated' || s.state === 'not_required' || s.state === 'unauthenticated');

function runCheck(argv: string[], env: NodeJS.ProcessEnv, ms: number): Promise<string | null> {
  return new Promise((resolve) => {
    const [cmd, ...args] = argv;
    if (!cmd) return resolve(null);
    let out = '';
    const child = spawn(cmd, args, { cwd: os.tmpdir(), env, stdio: ['ignore', 'pipe', 'ignore'] });
    const timer = setTimeout(() => {
      child.kill();
      resolve(null);
    }, ms);
    child.stdout?.setEncoding('utf8').on('data', (c: string) => {
      out += c;
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? out : null);
    });
  });
}

export function loginCommand(
  profile: AcpProfile,
  launch: LaunchSpec,
  methods: AcpAuthMethod[],
): string[] | undefined {
  // MiniMax advertises `acp login`, mainland China first: the registry's `mcode login --region global` instead.
  const term = profile.backend === 'minimax-acp' ? undefined : methods.find((m) => m.type === 'terminal');
  if (term) return [launch.command, ...launch.args, ...(term.args ?? [])];
  // The Vibe installer puts both entry points in the same folder, sometimes outside PATH.
  if (profile.backend === 'mistral-acp' && /^vibe-acp(?:\.exe)?$/i.test(path.basename(launch.command))) {
    return [launch.command.replace(/vibe-acp(?=(?:\.exe)?$)/i, 'vibe'), '--setup'];
  }
  // The harness registry's sign-in.
  return harnessLogin(profile.backend, launch);
}

/** codex-acp merges CODEX_CONFIG into the app-server thread resume config. */
function codexResumeConfig(config: string | undefined, model: string): string | undefined {
  try {
    const inherited: unknown = config ? JSON.parse(config) : {};
    if (!inherited || typeof inherited !== 'object' || Array.isArray(inherited)) return;
    if ('model' in inherited && inherited.model === model) return;
    return JSON.stringify({ ...inherited, model });
  } catch {
    // Let the adapter report an existing invalid CODEX_CONFIG as usual.
  }
}

/** One ACP backend registered from its CLI profile. */
export class AcpBackend implements AgentBackend {
  readonly id: AcpProfile['backend'];
  readonly profile: AcpProfile;
  readonly modelSwitch = true;
  readonly effortSwitch = true;
  get modes() {
    return this.profile.modes;
  }
  #deps: AcpDeps;
  /** Effort levels the agent advertised in its last session/new (probe or live session). */
  #effortInfo: EffortInfo | undefined;
  #remoteMcpSupport: { http: boolean; sse: boolean } | undefined;

  remoteMcpSupport() {
    return this.#remoteMcpSupport;
  }

  noteMcpCapabilities(caps: { http?: boolean; sse?: boolean } | undefined) {
    this.#remoteMcpSupport = { http: caps?.http === true, sse: caps?.sse === true };
  }

  constructor(profile: AcpProfile, deps: AcpDeps) {
    this.id = profile.backend;
    this.profile = profile;
    this.#deps = deps;
  }

  effortInfo(): EffortInfo | undefined {
    return this.#effortInfo;
  }

  /**
   * Remember the effort levels an agent advertised (its sessions and the models probe call this). Models
   * of one CLI can differ (Kimi Highspeed: on/max; its default model: low/high/max), so the CLI's list is
   * the union; a session asks its own model for the closest.
   */
  noteEfforts(info: EffortInfo): void {
    const prev = this.#effortInfo?.efforts ?? [];
    const all = [...new Set([...prev, ...info.efforts])];
    const rank = (e: string) => {
      const r = EFFORT_RANK.indexOf(e);
      return r < 0 ? EFFORT_RANK.length : r;
    };
    all.sort((a, b) => rank(a) - rank(b));
    this.#effortInfo = { ...this.#effortInfo, ...info, efforts: all };
  }

  async launch(): Promise<LaunchSpec> {
    return this.#deps.resolveLaunch(this.id);
  }

  #initParams() {
    return {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        subagents: {},
        // We run terminal sign-in methods ourselves (ag-login-term: W3's drawer, or copy the command).
        auth: { terminal: true },
      },
      // Honest client identity: Codex forwards it to OpenAI (research). The name comes only from APP_NAME.
      clientInfo: { name: APP_NAME, title: APP_NAME, version: this.#deps.appVersion },
    };
  }

  #spawn(launch: LaunchSpec, cwd: string, env: Record<string, string>): AgentProcess {
    return new AgentProcess(launch, cwd, env, this.#deps.log, this.#deps.timeouts?.kill ?? 3000);
  }

  async probe(): Promise<AgentBackendInfo> {
    const base: AgentBackendInfo = {
      backend: this.id,
      provider: BACKEND_PROVIDER[this.id],
      installed: false,
      login: { status: 'unknown', method: null },
      modes: this.profile.modes,
      capabilities: this.profile.capabilities,
    };
    let launch: LaunchSpec;
    try {
      launch = await this.launch();
    } catch {
      return base;
    }
    base.command = [launch.command, ...launch.args].join(' ');
    // Whatever the CLI makes of it, or says about it: a key kept here can be removed.
    if (launch.keyed) base.savedKey = true;
    if ('installed' in launch && launch.installed === false) return base;
    const proc = this.#spawn(launch, os.tmpdir(), {
      ...(this.#deps.env?.() ?? agentEnv()),
      ...(launch.env ?? {}),
    });
    // A definite auth/status_update the agent sends on its own (Codex, after it has read its login).
    let pushed: AcpAuthStatus | null = null;
    let onPushed: (s: AcpAuthStatus) => void = () => {};
    let settleTimer: NodeJS.Timeout | undefined;
    const settled = new Promise<AcpAuthStatus | null>((res) => {
      onPushed = res;
      settleTimer = setTimeout(() => res(null), this.#deps.timeouts?.authSettle ?? 4000);
    });
    proc.peer.onNotification((m, p) => {
      if (m !== 'auth/status_update' || !definite(p as AcpAuthStatus)) return;
      pushed = p as AcpAuthStatus;
      onPushed(pushed);
    });
    try {
      const init = await withTimeout(
        proc.peer.request<AcpInitializeResult>('initialize', this.#initParams()),
        this.#deps.timeouts?.initialize ?? 15_000,
        'initialize',
      );
      base.installed = true;
      if (init.agentInfo?.version) base.version = init.agentInfo.version;
      let status: AcpAuthStatus | null = null;
      if (init.agentCapabilities?.auth?.status) {
        status = await withTimeout(
          proc.peer.request<AcpAuthStatus>('auth/status', {}),
          5000,
          'auth/status',
        ).catch(() => null);
        // Codex answers "unknown" until it has read its login, then sends auth/status_update (~1 s later).
        if (!definite(status ?? pushed)) status = launch.mock ? status : ((await settled) ?? status);
        else status = definite(status) ? status : pushed;
      } else if (this.id === 'minimax-acp' && init.agentCapabilities?.sessionCapabilities?.list) {
        // mcode gates session/list on its own auth. It checks the active profile without a turn or a new session.
        status = await withTimeout(
          proc.peer.request('session/list', { cwd: os.tmpdir() }),
          20_000,
          'session/list',
        ).then(
          () => ({ state: 'authenticated' }),
          (e: unknown) => (classify(e).code === 'auth-expired' ? { state: 'unauthenticated' } : null),
        );
      } else {
        // No ACP auth/status (Kimi): the harness registry's own sign-in check, run on the same binary.
        const check = HARNESSES[this.profile.backend].loginCheck;
        const out = check
          ? await runCheck(
              [launch.command, ...check.args],
              { ...(this.#deps.env?.() ?? agentEnv()), ...(launch.env ?? {}) },
              8000,
            )
          : null;
        if (check && out !== null)
          status = { state: check.signedIn.test(out) ? 'authenticated' : 'unauthenticated' };
      }
      const caps = init.agentCapabilities?.sessionCapabilities;
      base.capabilities = {
        ...this.profile.capabilities,
        resume: Boolean(caps?.resume || init.agentCapabilities?.loadSession),
        list: Boolean(caps?.list),
        fork: Boolean(caps?.fork),
      };
      const active = status?.accounts?.find((a) => a.active) ?? status?.accounts?.[0];
      // Most CLIs cannot say whether they have a key. One that answers `auth/status` is taken at its word.
      const asked = Boolean(init.agentCapabilities?.auth?.status) && !launch.mock;
      const keyed = Boolean(launch.keyed) && !(asked && status?.state === 'unauthenticated');
      const keyCheck = HARNESSES[this.profile.backend].apiKey?.check;
      const onKey =
        !!keyCheck &&
        !launch.mock &&
        keyCheck.active.test(
          (await runCheck(
            harnessArgv(this.profile.backend, keyCheck.command, launch),
            { ...(this.#deps.env?.() ?? agentEnv()), ...(launch.env ?? {}) },
            8000,
          )) ?? '',
        );
      // A mock without auth/status counts as signed in; one that answers is taken at its word (ag-login QA).
      const login = keyed || (launch.mock && !status) ? 'signed-in' : authToLogin(status);
      base.login = {
        status: login,
        // Codex signed in with ChatGPT is a subscription, not the profile's default API key.
        method:
          login !== 'signed-in'
            ? null
            : keyed || onKey
              ? 'api-key'
              : active && /chatgpt/i.test(active.label)
                ? 'subscription'
                : this.profile.loginMethod,
        ...(active && !launch.mock && !keyed ? { plan: active.label } : {}),
      };
      // In the CLI's own store. MiniMax still names the source when its key is refused.
      const kept = keyCheck ? onKey : base.login.method === 'api-key';
      if (HARNESSES[this.profile.backend].apiKey?.cli && kept && !launch.mock) base.savedKey = true;
      const cmd = loginCommand(this.profile, launch, init.authMethods ?? []);
      if (cmd) base.loginCommand = cmd;
      if (launch.mock) base.mock = true;
    } catch (e) {
      // ENOENT → not installed; anything else → installed but broken.
      base.installed =
        proc.child.pid !== undefined && !(String(e).includes('ENOENT') || proc.exitCode === 127);
      if (base.installed) base.error = String((e as Error).message ?? e).slice(0, 300);
    } finally {
      clearTimeout(settleTimer);
      await proc.kill();
    }
    return base;
  }

  /**
   * The models this CLI offers: one session/new in an empty scratch folder (the CLI may keep a record of
   * that empty session in its own history), then close. Report startup failures to the caller.
   */
  async models(): Promise<ModelOption[] | null> {
    const launch = await this.launch();
    const dir = await mkdtemp(path.join(os.tmpdir(), `${APP_NAME}-models-`));
    const proc = this.#spawn(launch, dir, { ...(this.#deps.env?.() ?? agentEnv()), ...(launch.env ?? {}) });
    try {
      const init = await withTimeout(
        proc.peer.request<AcpInitializeResult>('initialize', this.#initParams()),
        this.#deps.timeouts?.initialize ?? 15_000,
        'initialize',
      );
      const setup = await withTimeout(
        proc.peer.request<AcpSessionSetup>('session/new', { cwd: dir, mcpServers: [] }),
        20_000,
        'session/new',
      );
      if (setup.sessionId && init.agentCapabilities?.sessionCapabilities?.close) {
        await withTimeout(
          proc.peer.request('session/close', { sessionId: setup.sessionId }),
          3000,
          'close',
        ).catch(() => {});
      }
      const eff = readEfforts(setup);
      if (eff) this.noteEfforts({ efforts: eff.efforts, ...(eff.default ? { default: eff.default } : {}) });
      return readModels(setup).models;
    } catch (e) {
      this.#deps.log.info('models probe failed', { backend: this.id, error: String(e) });
      throw e;
    } finally {
      await proc.kill();
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async listExternal(cwd: string): Promise<ExternalSession[]> {
    const launch = await this.launch();
    const proc = this.#spawn(launch, cwd, { ...(this.#deps.env?.() ?? agentEnv()), ...(launch.env ?? {}) });
    try {
      const init = await withTimeout(
        proc.peer.request<AcpInitializeResult>('initialize', this.#initParams()),
        this.#deps.timeouts?.initialize ?? 15_000,
        'initialize',
      );
      if (!init.agentCapabilities?.sessionCapabilities?.list) return [];
      const out: ExternalSession[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 5; page++) {
        const res = await withTimeout(
          proc.peer.request<{
            sessions?: Array<{
              sessionId: string;
              cwd?: string;
              title?: string | null;
              updatedAt?: string | null;
            }>;
            nextCursor?: string | null;
          }>('session/list', cursor ? { cwd, cursor } : { cwd }),
          15_000,
          'session/list',
        );
        for (const s of res.sessions ?? []) {
          out.push({
            externalId: s.sessionId,
            backend: this.id,
            title: s.title || 'Untitled session',
            updatedAt: s.updatedAt ?? '',
            ...(s.cwd ? { cwd: s.cwd } : {}),
          });
        }
        if (!res.nextCursor) break;
        cursor = res.nextCursor;
      }
      return out;
    } finally {
      await proc.kill();
    }
  }

  async deleteExternal(ids: string[], agents: string[]): Promise<string[]> {
    const command = this.#deps.resolveDelete?.();
    if (command) return this.#deleteByCommand(command, ids, agents);
    const launch = await this.launch();
    const proc = this.#spawn(launch, os.tmpdir(), {
      ...(this.#deps.env?.() ?? agentEnv()),
      ...(launch.env ?? {}),
    });
    // Without its conversation a sub-agent is all there is to delete, so then what is left of it counts.
    const asked = ids.length ? ids : agents;
    const kept = new Set(asked);
    try {
      const init = await withTimeout(
        proc.peer.request<AcpInitializeResult>('initialize', this.#initParams()),
        this.#deps.timeouts?.initialize ?? 15_000,
        'initialize',
      );
      if (!init.agentCapabilities?.sessionCapabilities?.delete) return asked;
      for (const sessionId of [...agents, ...ids]) {
        try {
          await withTimeout(proc.peer.request('session/delete', { sessionId }), 15_000, 'session/delete');
          kept.delete(sessionId);
        } catch (e) {
          // Nothing left to delete is what was asked for.
          if (ALREADY_GONE.test(String(e))) kept.delete(sessionId);
          else if (kept.has(sessionId))
            this.#deps.log.warn('deleting a CLI session failed', { backend: this.id, error: String(e) });
        }
      }
    } catch (e) {
      this.#deps.log.warn('deleting CLI sessions failed', { backend: this.id, error: String(e) });
    } finally {
      await proc.kill();
    }
    return [...kept];
  }

  async #deleteByCommand(command: LaunchSpec, ids: string[], agents: string[]): Promise<string[]> {
    const env = { ...(this.#deps.env?.() ?? agentEnv()), ...(command.env ?? {}) };
    const kept: string[] = [];
    for (const id of [...agents, ...ids]) {
      // An id is a UUID: never let one read as an option.
      const error = /^\w[\w-]*$/.test(id)
        ? await new Promise<string | null>((resolve) => {
            execFile(
              command.command,
              [...command.args, id],
              { env, cwd: os.tmpdir(), timeout: 15_000, windowsHide: true },
              (e, _out, stderr) => resolve(e ? stderr || String(e) : null),
            ).stdin?.end();
          })
        : 'not a session id';
      if (
        error === null ||
        (ids.length && !ids.includes(id)) ||
        (await this.#deps.hasSession?.(id)) === false
      )
        continue;
      this.#deps.log.warn('deleting a CLI session failed', { backend: this.id, error: error.slice(0, 300) });
      kept.push(id);
    }
    return kept;
  }

  async start(opts: BackendStartOptions, sink: BackendSink): Promise<BackendSession> {
    const launch = await this.launch();
    // spawn reports ENOENT for both a missing program and a removed working directory.
    const folder = await stat(opts.cwd).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    });
    if (!folder?.isDirectory())
      throw new Error(
        `The working folder is missing. Restore ${opts.cwd} and retry, or start a new chat in an existing checkout.`,
      );
    const native = nativeMode(this.profile, opts.mode);
    const env: Record<string, string> = {
      ...opts.env,
      ...(launch.env ?? {}),
      ...(native && this.profile.launchModeEnv ? this.profile.launchModeEnv(native) : {}),
    };
    const resumeModel = this.id === 'codex-acp' && opts.resumeExternalId ? opts.model : undefined;
    const override = resumeModel ? codexResumeConfig(env.CODEX_CONFIG, resumeModel) : undefined;
    const start = async (config?: string): Promise<BackendSession> => {
      const proc = this.#spawn(launch, opts.cwd, config ? { ...env, CODEX_CONFIG: config } : env);
      const session = new AcpSession(this, proc, opts, sink, this.#deps.log);
      try {
        await session.open(
          this.#initParams(),
          this.#deps.timeouts?.initialize ?? 30_000,
          config ? resumeModel : undefined,
        );
      } catch (e) {
        if (e instanceof UnavailableResumeModel) {
          await session.close();
          throw e;
        }
        session.abandon();
        await proc.kill();
        throw classifyStartError(e, proc);
      }
      return session;
    };
    try {
      return await start(override);
    } catch (e) {
      if (!(e instanceof UnavailableResumeModel)) throw e;
      // Reopen with the user's original config. The ordinary startup switch reports an unavailable model.
      return start();
    }
  }
}
