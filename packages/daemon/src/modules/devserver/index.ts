import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import {
  APP_ENV_PREFIX,
  DETECTED_PREFIX,
  type DevServerConfig,
  type DevServerState,
  type HubToolInput,
  type PreviewDriver,
  REPO_CONFIG_DIR,
  type SessionSummary,
} from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import { isWithin, resolveInside } from '../../core/paths.ts';
import type { Router } from '../../core/router.ts';
import { Signer } from '../../core/signing.ts';
import { repoIdFor } from '../repos/index.ts';
import { listCheckouts } from '../worktrees/index.ts';
import { type DetectedServer, detectServers, inside } from './detect.ts';
import { type PreviewProxy, startPreviewProxy, TICKET_PARAM, TICKET_TTL_MS } from './proxy.ts';
import { readRunConfigs, writeRunConfigs } from './runconfig.ts';
import { stopWindowsListener } from './windows.ts';

const LOG_CAP = 200_000;
const READY_TIMEOUT_MS = 90_000;
const KILL_GRACE_MS = 3_000;
/** Process discovery: at most this often per repo, however many views ask. */
const DETECT_CACHE_MS = 1_500;

/** A server something else started for the workspace (an agent's `npm run dev`), found by `detectServers`. */
interface Found {
  repoId: string;
  server: DetectedServer;
  proxy?: PreviewProxy;
  /** The proxy being bound: concurrent reads share it instead of each binding one. */
  proxyStart?: Promise<PreviewProxy | undefined>;
  scope: string;
}

interface Scan {
  at?: number;
  p: Promise<Found[]>;
  /** The process list could not be read: an empty answer then says nothing about what runs. */
  failed?: boolean;
}

interface Run {
  cwd: string;
  root: string;
  repoId: string;
  config: DevServerConfig;
  status: DevServerState['status'];
  proc?: ChildProcess;
  exitCode?: number;
  logs: string;
  runId: string;
  end: number;
  proxy?: PreviewProxy;
  target: { host: string; port: number };
  stopping: boolean;
  scope: string;
}

/** Everything of ours stays out of the dev server's environment: it runs untrusted repo code. */
export function childEnv(base: NodeJS.ProcessEnv, config: DevServerConfig): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) if (!k.startsWith(`${APP_ENV_PREFIX}_`)) env[k] = v;
  return { ...env, ...config.env, PORT: String(config.port), BROWSER: 'none', FORCE_COLOR: '0' };
}

const probe = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const s = net.connect({ host, port, timeout: 400 }, () => {
      s.destroy();
      resolve(true);
    });
    s.on('error', () => resolve(false));
    s.on('timeout', () => {
      s.destroy();
      resolve(false);
    });
  });

export interface DevServerModuleOptions {
  preview?: PreviewDriver;
  /** The processes the agents of this workspace hold, pid → start time (the sessions module). */
  agentProcesses: (repoId: string) => ReadonlyMap<number, string>;
}

/**
 * Per-repo run configs (`.<APP_NAME>/run.json`, D16), dev-server processes, logs, and one isolated
 * preview proxy per running config. Nothing starts without an explicit `devserver.start`, and
 * every child is killed when the daemon stops (D14).
 */
export function registerDevServer(router: Router, ctx: DaemonContext, opts: DevServerModuleOptions) {
  const signer = new Signer();
  let active:
    | { requestId: string; repoId: string; origins: string[]; controller: AbortController }
    | undefined;
  function cancelPreview(proxy: PreviewProxy) {
    if (active?.origins.includes(proxy.origin)) active.controller.abort();
  }
  function retire(proxy?: PreviewProxy) {
    if (!proxy) return;
    cancelPreview(proxy);
    return proxy.close();
  }
  const runs = new Map<string, Run>();
  /** A start in progress per key, reserved before its first await so a second start joins it. */
  const starts = new Map<string, Promise<Run>>();
  const key = (repoId: string, configId: string) => `${repoId}\0${configId}`;
  const found = new Map<string, Found>();
  /** `at`: when it finished. A scan still running is joined, however long it takes. */
  const scans = new Map<string, Scan>();
  const shutdown = new AbortController();
  let stopped = false;
  let detectWarned = false;
  const extraHosts = (process.env[`${APP_ENV_PREFIX}_PREVIEW_HOSTS`] ?? '').split(',').filter(Boolean);

  /** `full` carries URLs and a fresh single-use ticket; broadcast events never do. */
  const snapshot = (r: Run, full: boolean): DevServerState => {
    const s: DevServerState = { repoId: r.repoId, configId: r.config.id, status: r.status };
    if (r.proc?.pid && r.status !== 'stopped' && r.status !== 'crashed') s.pid = r.proc.pid;
    if (r.exitCode !== undefined) s.exitCode = r.exitCode;
    if (full && r.status === 'running' && r.proxy) {
      s.localUrl = `http://localhost:${r.config.port}`;
      const { token } = signer.sign({ k: 'preview-ticket', s: r.scope }, TICKET_TTL_MS);
      s.previewUrl = `${r.proxy.origin}/?${TICKET_PARAM}=${token}`;
    }
    return s;
  };
  const publish = (r: Run) => ctx.bus.emit('devserver.state', snapshot(r, false));
  const append = (r: Run, chunk: string) => {
    // A previous process can still drain its pipes after a restart.
    if (runs.get(key(r.repoId, r.config.id)) !== r) return;
    r.end += chunk.length;
    r.logs = (r.logs + chunk).slice(-LOG_CAP);
    ctx.bus.emit('devserver.log', {
      repoId: r.repoId,
      configId: r.config.id,
      chunk,
      runId: r.runId,
      end: r.end,
    });
  };

  const allowedHosts = () => extraHosts;

  /** The repo and its linked worktrees: agents in a worktree run their servers there. */
  async function roots(repoPath: string): Promise<string[]> {
    const wt = await listCheckouts(repoPath).catch(() => []);
    return [...new Set([repoPath, ...wt.map((c) => c.path)])];
  }

  function scan(repoId: string, repoPath: string, fresh = false): Scan {
    const cached = scans.get(repoId);
    if (!fresh && cached && (cached.at === undefined || Date.now() - cached.at < DETECT_CACHE_MS))
      return cached;
    const entry: Scan = { p: Promise.resolve([]) };
    entry.p = (async () => {
      // Stop and agent access need a snapshot taken after the request. Queue it
      // behind the older poll so that poll cannot overwrite the new ownership.
      if (cached && cached.at === undefined) await cached.p;
      if (stopped) return [];
      // Our own processes and the dev servers this tab started are listed already.
      const ours = { pids: new Set([process.pid]), ports: new Set<number>() };
      for (const r of runs.values()) {
        if (r.status === 'running' || r.status === 'starting') ours.ports.add(r.config.port);
        if (r.proxy) ours.ports.add(r.proxy.port);
      }
      for (const f of found.values()) if (f.proxy) ours.ports.add(f.proxy.port);
      const servers = await detectServers(
        await roots(repoPath),
        ours,
        opts.agentProcesses(repoId),
        shutdown.signal,
      ).catch((e: unknown) => {
        entry.failed = true;
        if (!detectWarned) {
          detectWarned = true;
          ctx.log.warn('dev server detection unavailable: servers started outside the app are not listed', {
            error: e instanceof Error ? e.message : String(e),
          });
        }
        return [];
      });
      // Shut down meanwhile: nobody would close a proxy made from here on.
      if (stopped) return [];
      const live = new Set<string>();
      for (const server of servers) {
        const k = key(repoId, `${DETECTED_PREFIX}${server.port}`);
        live.add(k);
        const prev = found.get(k);
        if (
          prev &&
          prev.server.pid === server.pid &&
          prev.server.started === server.started &&
          prev.server.host === server.host &&
          prev.server.cwd === server.cwd
        )
          prev.server = server;
        else {
          void retire(prev?.proxy);
          found.set(k, { repoId, server, scope: randomUUID() });
        }
      }
      for (const [k, f] of found) {
        if (f.repoId !== repoId || live.has(k)) continue;
        void retire(f.proxy);
        found.delete(k);
      }
      return [...found.values()].filter((f) => f.repoId === repoId);
    })();
    scans.set(repoId, entry);
    const done = () => {
      entry.at = Date.now();
    };
    entry.p.then(done, done);
    return entry;
  }

  async function foundSnapshot(f: Found): Promise<DevServerState> {
    const { server } = f;
    const s: DevServerState = {
      repoId: f.repoId,
      configId: `${DETECTED_PREFIX}${server.port}`,
      status: 'running',
      pid: server.pid,
      detected: {
        instanceId: f.scope,
        port: server.port,
        pid: server.pid,
        command: server.command,
        cwd: server.cwd,
      },
    };
    // Same isolation as a configured server: the page is only ever shown through its own proxy origin.
    const proxy = await foundProxy(f);
    const h = server.host.includes(':') ? `[${server.host}]` : server.host;
    s.localUrl = `http://${h === '127.0.0.1' ? 'localhost' : h}:${server.port}`;
    if (proxy) {
      const { token } = signer.sign({ k: 'preview-ticket', s: f.scope }, TICKET_TTL_MS);
      s.previewUrl = `${proxy.origin}/?${TICKET_PARAM}=${token}`;
    }
    return s;
  }

  /** One proxy per detected server, however many reads race; none if it was forgotten meanwhile. */
  function foundProxy(f: Found): Promise<PreviewProxy | undefined> {
    if (f.proxy) return Promise.resolve(f.proxy);
    f.proxyStart ??= startPreviewProxy({
      signer,
      scope: f.scope,
      target: () => ({ host: f.server.host, port: f.server.port }),
      allowedHosts,
    }).then(
      async (p) => {
        f.proxyStart = undefined;
        // Stopped, gone from the scan or shut down while it bound: nobody would close it later.
        if (found.get(key(f.repoId, `${DETECTED_PREFIX}${f.server.port}`)) !== f) {
          await p.close();
          return undefined;
        }
        f.proxy = p;
        return p;
      },
      (e: unknown) => {
        f.proxyStart = undefined;
        throw e;
      },
    );
    return f.proxyStart;
  }

  /** A kill in progress: a second caller (Stop, then quit) waits for it instead of finding the shell gone. */
  const dying = new WeakMap<ChildProcess, Promise<void>>();

  async function killTree(r: Run): Promise<void> {
    const p = r.proc;
    if (!p) return;
    const pending = dying.get(p);
    if (pending) return pending;
    // No pid: the spawn failed, nothing runs (and kill() would signal pid 0, our own process group).
    if (!p.pid || p.exitCode !== null || p.signalCode !== null) return;
    const done = endTree(p, p.pid);
    dying.set(p, done);
    return done;
  }

  async function endTree(p: ChildProcess, pid: number): Promise<void> {
    const exited = new Promise<void>((resolve) => p.once('exit', () => resolve()));
    const group = process.platform !== 'win32';
    const send = (sig: NodeJS.Signals) => {
      try {
        if (group) process.kill(-pid, sig);
        else p.kill(sig);
      } catch {
        /* already gone */
      }
    };
    const left = () => {
      try {
        return group && process.kill(-pid, 0);
      } catch {
        return false;
      }
    };
    const deadline = performance.now() + KILL_GRACE_MS;
    send('SIGTERM');
    const timer = setTimeout(() => send('SIGKILL'), KILL_GRACE_MS);
    await exited;
    clearTimeout(timer);
    // The shell can be gone before what it started: that gets the rest of the grace period, then the same end.
    while (left() && performance.now() < deadline) await new Promise((res) => setTimeout(res, 50));
    if (left()) send('SIGKILL');
  }

  async function findConfig(repoId: string, configId: string) {
    const repo = await ctx.repos.requireLocation(repoId);
    const config = (await readRunConfigs(repo.path)).find((c) => c.id === configId);
    if (!config) return fail('not_found', `no run configuration "${configId}"`);
    return { repo, config };
  }

  function start(repoId: string, configId: string): Promise<Run> {
    const k = key(repoId, configId);
    const existing = runs.get(k);
    if (existing && (existing.status === 'running' || existing.status === 'starting'))
      return Promise.resolve(existing);
    let p = starts.get(k);
    if (!p) {
      p = launch(repoId, configId).finally(() => starts.delete(k));
      starts.set(k, p);
    }
    return p;
  }

  async function launch(repoId: string, configId: string): Promise<Run> {
    const { repo, config } = await findConfig(repoId, configId);
    const cwd = config.cwd ? await resolveInside(repo.path, config.cwd) : repo.path;
    const r: Run = {
      cwd,
      root: repo.path,
      repoId,
      config,
      status: 'starting',
      logs: '',
      runId: randomUUID(),
      end: 0,
      target: { host: '127.0.0.1', port: config.port },
      stopping: false,
      scope: `${repoId}/${configId}`,
    };
    runs.set(key(repoId, configId), r);
    append(r, `$ ${config.command}\n`);
    const proc = spawn(config.command, {
      shell: true,
      cwd,
      env: childEnv(process.env, config),
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    r.proc = proc;
    proc.stdout?.on('data', (d: Buffer) => append(r, d.toString()));
    proc.stderr?.on('data', (d: Buffer) => append(r, d.toString()));
    proc.on('error', (e) => {
      append(r, `failed to start: ${e.message}\n`);
      // A spawn failure never emits 'exit': settle the run here, or it stays "starting" and blocks every restart.
      if (proc.pid !== undefined || r.proc !== proc) return;
      r.status = 'crashed';
      publish(r);
    });
    proc.on('exit', (code, signal) => {
      if (r.proc !== proc) return;
      r.exitCode = code ?? undefined;
      r.status = r.stopping || code === 0 ? 'stopped' : 'crashed';
      append(r, `\nProcess exited (${signal ?? `code ${code}`})\n`);
      void retire(r.proxy);
      r.proxy = undefined;
      publish(r);
    });
    publish(r);
    // A proxy that cannot bind leaves a server nobody can open: stop it rather than leave it "starting".
    void waitReady(r, proc).catch((e: unknown) => {
      append(r, `\nPreview proxy failed: ${e instanceof Error ? e.message : String(e)}. Stopping it.\n`);
      return stop(r);
    });
    return r;
  }

  async function waitReady(r: Run, proc: ChildProcess): Promise<void> {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    // Over as soon as the run is stopped or gone. A process ended by a signal has no exit code, so that alone
    // would keep probing, and adopt whatever listens on the port next.
    const starting = () => r.proc === proc && r.status === 'starting' && !r.stopping;
    while (starting() && Date.now() < deadline) {
      for (const host of ['127.0.0.1', '::1']) {
        if (await probe(host, r.config.port)) {
          r.target = { host, port: r.config.port };
          const proxy = await startPreviewProxy({
            signer,
            scope: r.scope,
            target: () => r.target,
            allowedHosts,
          });
          if (!starting()) {
            void proxy.close();
            return;
          }
          r.proxy = proxy;
          r.status = 'running';
          publish(r);
          return;
        }
      }
      await new Promise((res) => setTimeout(res, 300));
    }
    if (starting()) {
      append(
        r,
        `\nNothing listened on port ${r.config.port} after ${READY_TIMEOUT_MS / 1000}s. Stopping it.\n`,
      );
      await killTree(r);
    }
  }

  async function stop(r: Run): Promise<void> {
    r.stopping = true;
    if (r.proxy) cancelPreview(r.proxy);
    await killTree(r);
    if (r.status === 'starting' || r.status === 'running') {
      r.status = 'stopped';
      publish(r);
    }
  }

  ctx.onStop.push(async () => {
    stopped = true;
    shutdown.abort();
    active?.controller.abort();
    // A start in flight would otherwise spawn after this list was read.
    await Promise.allSettled([...starts.values()]);
    await Promise.all([...runs.values()].map((r) => stop(r)));
    await Promise.all([...runs.values()].map((r) => r.proxy?.close()));
    // Detected servers belong to whoever started them: only our proxies go. Forgetting them first
    // makes a proxy still binding close itself.
    const detected = [...found.values()];
    found.clear();
    await Promise.all(
      detected.map(async (f) => {
        await f.proxyStart?.catch(() => undefined);
        await f.proxy?.close();
      }),
    );
  });

  router.register('devserver.configs', async ({ repoId }) =>
    readRunConfigs((await ctx.repos.requireLocation(repoId)).path),
  );
  router.register('devserver.saveConfigs', async ({ repoId, configs }) =>
    writeRunConfigs((await ctx.repos.requireLocation(repoId)).path, configs),
  );
  router.register('devserver.takeOver', ({ repoId, requestId }) => {
    if (active?.repoId === repoId && active.requestId === requestId) active.controller.abort();
    return null;
  });
  router.register('devserver.state', async ({ repoId, scope }) => {
    const repo = await ctx.repos.requireLocation(repoId);
    if (scope === 'external') {
      const selected = scan(repoId, repo.path);
      const detected = await selected.p;
      if (selected.failed)
        return fail(
          'internal',
          'Could not discover external servers. Check process permissions or add a run configuration.',
        );
      return Promise.all(detected.map(foundSnapshot));
    }
    const [configs, detected] = await Promise.all([
      readRunConfigs(repo.path),
      scope === 'managed'
        ? []
        : scope === 'known'
          ? [...found.values()].filter((f) => f.repoId === repoId && f.proxy)
          : scan(repoId, repo.path).p,
    ]);
    const configured = configs.map((c) => {
      const r = runs.get(key(repoId, c.id));
      return r ? snapshot(r, true) : ({ repoId, configId: c.id, status: 'stopped' } satisfies DevServerState);
    });
    // A configured port is excluded from external scans. Reuse its owner's proxy and
    // process instead of copying the configuration or launching a second server.
    const nearby: DevServerState[] = [];
    for (const r of runs.values()) {
      if (r.repoId === repoId || r.status !== 'running' || !r.proc?.pid) continue;
      if (!inside(r.root, [repo.path]) && !inside(r.cwd, [repo.path])) continue;
      const { port, command } = r.config;
      nearby.push({
        ...snapshot(r, true),
        repoId,
        configId: `${DETECTED_PREFIX}${port}`,
        detected: {
          port,
          command,
          pid: r.proc.pid,
          cwd: r.cwd,
          managed: { repoId: r.repoId, configId: r.config.id },
        },
      });
    }
    return [...configured, ...nearby, ...(await Promise.all(detected.map((f) => foundSnapshot(f))))];
  });
  router.register('devserver.start', async ({ repoId, configId }) => {
    if (configId.startsWith(DETECTED_PREFIX))
      return fail('bad_request', 'This server was started outside the app: start it where it was started.');
    const r = await start(repoId, configId);
    return snapshot(r, true);
  });
  router.register('devserver.stop', async ({ repoId, configId, pid, instanceId }) => {
    if (configId.startsWith(DETECTED_PREFIX)) {
      // Look again first: the port may belong to another process by now, and that one was not asked about.
      const selected = scan(repoId, (await ctx.repos.requireLocation(repoId)).path, true);
      await selected.p;
      if (selected.failed)
        return fail('internal', 'Could not read which servers run. Nothing was stopped: try again.');
    }
    const f = found.get(key(repoId, configId));
    if (f && ((pid !== undefined && pid !== f.server.pid) || instanceId !== f.scope))
      return fail('conflict', 'Another server runs on that port now. Nothing was stopped.');
    if (f) {
      // The user pressed Stop on it: end that process (the one listening, not whoever launched it).
      try {
        if (process.platform === 'win32' && f.server.started)
          await stopWindowsListener(f.server.pid, f.server.started, shutdown.signal);
        else process.kill(f.server.pid, 'SIGTERM');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH')
          return fail('internal', 'Could not stop the server. Check process permissions and try again.');
      }
      if (found.get(key(repoId, configId)) !== f)
        return fail('conflict', 'Server list changed while stopping. Refresh Preview.');
      void retire(f.proxy);
      found.delete(key(repoId, configId));
      scans.delete(repoId);
      const s: DevServerState = { repoId, configId, status: 'stopped' };
      ctx.bus.emit('devserver.state', s);
      return s;
    }
    if (configId.startsWith(DETECTED_PREFIX)) return { repoId, configId, status: 'stopped' as const };
    const r = runs.get(key(repoId, configId));
    if (!r) return { repoId, configId, status: 'stopped' as const };
    if (pid !== undefined && pid !== r.proc?.pid)
      return fail('conflict', 'Another server runs on that port now. Nothing was stopped.');
    await stop(r);
    return snapshot(r, true);
  });
  router.register('devserver.logTail', ({ repoId, configId }) => {
    const run = runs.get(key(repoId, configId));
    return { runId: run?.runId ?? '', end: run?.end ?? 0, chunk: run?.logs.slice(-60_000) ?? '' };
  });
  router.register('devserver.logs', async ({ repoId, configId, tail }) => {
    const logs = runs.get(key(repoId, configId))?.logs ?? '';
    return tail ? logs.split('\n').slice(-tail).join('\n') : logs;
  });

  const unavailable = (session: SessionSummary) =>
    session.archived || ['done', 'stopped', 'error', 'paused', 'login-needed'].includes(session.state);

  async function interact(caller: SessionSummary, input: HubToolInput<'dev_preview'>, signal?: AbortSignal) {
    if (!opts.preview || stopped) return fail('conflict', 'Dev server preview requires the desktop app.');
    if (unavailable(caller)) return fail('forbidden', 'This session is no longer active.');
    // Discovery also lists ancestors and sibling worktrees. Never grant control based on that alone.
    // A linked checkout has its own Preview id even when its chat belongs to the main project.
    const checkout = repoIdFor(caller.worktreePath);
    if (active) return fail('conflict', 'Another agent is using the preview.');
    const controller = new AbortController();
    const cancel = AbortSignal.any([controller.signal, ...(signal ? [signal] : [])]);
    const origins: string[] = [];
    const configs: string[] = [];
    const requestId = randomUUID();
    active = { origins, controller, requestId, repoId: checkout };
    const notify = (phase: 'finding' | 'acting' | 'finished' | 'failed') =>
      ctx.bus.emit('devserver.activity', {
        provider: caller.provider,
        repoId: checkout,
        sessionId: caller.id,
        requestId,
        phase,
        configs: [...configs],
      });
    const off = ctx.bus.onAny((topic, data) => {
      if (topic === 'session.updated') {
        const session = data as SessionSummary;
        if (
          session.id === caller.id &&
          (unavailable(session) || session.worktreePath !== caller.worktreePath)
        )
          controller.abort();
      }
      if (topic === 'session.removed' && (data as { sessionId: string }).sessionId === caller.id)
        controller.abort();
    });
    let finished = false;
    try {
      notify('finding');
      const candidates = [...runs.values()].filter(
        (r) => r.repoId === checkout && !r.stopping && isWithin(caller.worktreePath, r.cwd),
      );
      const starting = candidates.filter((r) => r.status === 'starting');
      if (starting.length && !candidates.some((r) => r.status === 'running') && !cancel.aborted) {
        // Wait only on these process instances. A later restart cannot inherit this request.
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            cancel.removeEventListener('abort', done);
            unsubscribe();
            resolve();
          };
          const timer = setTimeout(done, 4000);
          const unsubscribe = ctx.bus.onAny((topic) => {
            if (topic === 'devserver.state' && starting.some((r) => r.status !== 'starting')) done();
          });
          cancel.addEventListener('abort', done, { once: true });
        });
      }
      for (const run of candidates) {
        if (
          runs.get(key(checkout, run.config.id)) === run &&
          run.status === 'running' &&
          !run.stopping &&
          run.proxy
        ) {
          origins.push(run.proxy.origin);
          configs.push(run.config.id);
        }
      }
      const eligible = (f: Found) =>
        f.repoId === checkout && !!f.server.cwd && isWithin(caller.worktreePath, f.server.cwd);
      const known = [...found.values()].filter((f) => eligible(f) && f.proxy);
      // Pin the displayed identities before refreshing. A replacement cancels, never retargets.
      for (const f of known)
        if (f.proxy) {
          origins.push(f.proxy.origin);
          configs.push(`${DETECTED_PREFIX}${f.server.port}`);
        }
      if (cancel.aborted) return fail('conflict', 'Preview changed or request cancelled. Inspect again.');
      if (known.length === 0 && !origins.length && starting.length)
        return fail(
          'conflict',
          starting.some((r) => r.status === 'starting')
            ? 'The server is still starting. Wait for Ready or check the logs.'
            : 'Server startup interrupted. Check Preview logs.',
        );
      let discovery: Scan | undefined;
      if (known.length) await scan(checkout, caller.worktreePath, true).p;
      else if (!origins.length) {
        // A request can precede the first poll. Only discover a registered checkout here.
        const location = await ctx.repos.requireLocation(checkout).catch(() => null);
        if (location && !cancel.aborted) {
          discovery = scan(checkout, location.path, true);
          const fresh = await discovery.p;
          for (const f of fresh.filter(eligible)) {
            if (cancel.aborted) break;
            const proxy = await foundProxy(f);
            if (!proxy || found.get(key(checkout, `${DETECTED_PREFIX}${f.server.port}`)) !== f)
              return fail('conflict', 'Preview changed. Inspect again.');
            origins.push(proxy.origin);
            configs.push(`${DETECTED_PREFIX}${f.server.port}`);
          }
        }
      }
      if (cancel.aborted) return fail('conflict', 'Preview changed or request cancelled. Inspect again.');
      if (!origins.length)
        return fail(
          'not_found',
          discovery?.failed
            ? `Background server discovery failed. See app_guide for ${REPO_CONFIG_DIR}/run.json and use Start in Preview → Dev server.`
            : 'Open Preview → Dev server in this checkout. Start the project server here and wait for HTTP readiness.',
        );
      notify('acting');
      const result = await opts.preview(origins, input, cancel);
      finished = true;
      return result;
    } finally {
      notify(finished ? 'finished' : 'failed');
      off();
      active = undefined;
    }
  }
  return { interact };
}
