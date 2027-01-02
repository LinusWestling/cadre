import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import {
  APP_NAME,
  type ConnectAccess,
  type EventMap,
  PROTOCOL_VERSION,
  type PreviewDriver,
} from '@aieditor/shared';
import type { DaemonConfig } from './core/config.ts';
import type { DaemonContext } from './core/context.ts';
import { EventBus } from './core/events.ts';
import { createLogger, daemonLogFile } from './core/log.ts';
import { Router } from './core/router.ts';
import type { AccountDeps } from './modules/account/index.ts';
import { subagentHistory } from './modules/agents/index.ts';
import { registerModules } from './modules/index.ts';
import type { ConnectDeps } from './modules/remote/index.ts';
import { RepoRegistry } from './modules/repos/registry.ts';
import { LiveSessionRegistry } from './modules/sessions/live.ts';
import { SettingsStore } from './modules/settings/store.ts';
import { ServerAuth } from './server/auth.ts';
import { createHttpHandler } from './server/http.ts';
import { WsServer } from './server/ws.ts';

export interface RunningDaemon {
  port: number;
  url: string;
  ctx: DaemonContext;
  stop(): Promise<void>;
}

/** What the process hosting the daemon (the Electron shell) wants to hear about. */
export interface DaemonHost {
  /** The managed relay. Only a host that can protect its keys supplies this. */
  connect?: ConnectDeps;
  /** The optional account. Only a host with a window and protected storage supplies this. */
  account?: AccountDeps;
  preview?: PreviewDriver;
  /** Remote access started needing, or stopped needing, an awake computer (D47). */
  keepAwake(on: boolean): void;
  /** Whether the app should open when the user logs in: remote access is switched on (D78). */
  openAtLogin?(on: boolean): void;
}

/** Start the daemon: one loopback HTTP server carrying the UI, the API WebSocket and module routes. */
export async function startDaemon(config: DaemonConfig, host?: DaemonHost): Promise<RunningDaemon> {
  const log = createLogger('daemon', config.quiet, daemonLogFile(config.dataDir));
  const bus = new EventBus();
  // Subscribed before any module starts: a saved provider re-enables while the daemon is starting.
  let awake = false;
  let tunnel = false;
  /** Unknown until Connect has opened its sealed record. */
  let phones: number | undefined;
  bus.onAny((topic, data) => {
    if (topic === 'remote.status') {
      const { state } = data as EventMap['remote.status'];
      tunnel = state === 'starting' || state === 'on';
    } else if (topic === 'connect.changed') phones = (data as EventMap['connect.changed']).phones;
    else return;
    const on = tunnel || !!phones;
    if (on === awake) return;
    awake = on;
    host?.keepAwake(on);
  });
  const settings = new SettingsStore(config.dataDir);
  const repos = new RepoRegistry(config.dataDir);
  await Promise.all([settings.load(), repos.load()]);
  // Follows the saved switch, not the tunnel's state: a tunnel that is retrying must still come back
  // after the computer restarts.
  let atLogin: boolean | undefined;
  const syncAtLogin = () => {
    const { provider, openAtLogin } = settings.get().remote;
    const wanted = openAtLogin !== false;
    // At startup, do not take the login item away before Connect has answered, or while its record is locked.
    if (wanted && provider === null && phones === undefined && atLogin === undefined) return;
    const on = wanted && (provider !== null || !!phones);
    if (on === atLogin) return;
    atLogin = on;
    host?.openAtLogin?.(on);
  };
  syncAtLogin();
  // Remote access switches its own setting (remote.enable / remote.disable) and then reports its status.
  bus.onAny((topic) => {
    if (topic === 'settings.changed' || topic === 'remote.status' || topic === 'connect.changed')
      syncAtLogin();
  });
  const sessions = new LiveSessionRegistry({
    dataDir: config.dataDir,
    bus,
    log: log.child('sessions'),
    settings,
    repos,
    subagentHistory: subagentHistory(),
  });
  await sessions.load();
  const auth = new ServerAuth();
  const ctx: DaemonContext = {
    config,
    bus,
    log,
    repos,
    settings,
    sessions,
    httpRoutes: [],
    onStop: [],
    onStart: [],
    auth,
  };

  const router = new Router(log.child('rpc'));
  router.register('app.info', (_p, caller) =>
    appInfo(caller.role, caller.connect ? auth.devices.access?.(caller.deviceId) : undefined),
  );
  const { stopRemote, stopAccount } = registerModules(
    router,
    ctx,
    host?.preview,
    host?.connect ? { ...host.connect, accept: (socket) => ws.connect(socket) } : undefined,
    host?.account,
  );

  const appInfo = (role: 'desktop' | 'device', connect?: ConnectAccess) => ({
    name: APP_NAME,
    version: config.version,
    protocol: PROTOCOL_VERSION,
    platform: process.platform,
    role,
    hostname: os.hostname(),
    dev: config.dev,
    ...(connect ? { connect } : {}),
  });

  const policy = auth.policy;
  for (const o of config.allowedOrigins) policy.allowOrigin(o);
  const ws = new WsServer({
    router,
    bus,
    log: log.child('ws'),
    auth,
    desktopToken: config.desktopToken,
    appInfo,
  });
  const server: Server = createServer(
    createHttpHandler({
      uiDir: config.uiDir,
      policy,
      routes: ctx.httpRoutes,
    }),
  );
  server.on('upgrade', (req, socket, head) => ws.handleUpgrade(req, socket, head));

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  policy.allowLoopback(port);
  const url = `http://127.0.0.1:${port}`;
  log.info('listening', { url });
  for (const hook of ctx.onStart.splice(0)) {
    try {
      await hook({ port, url });
    } catch (e) {
      log.error('start hook failed', { error: String(e) });
    }
  }

  return {
    port,
    url,
    ctx,
    stop: async () => {
      // Session teardown can take longer than the desktop's shutdown deadline during an update.
      const remoteStopped = stopRemote().catch((e) =>
        log.warn('stopping remote access failed', { error: String(e) }),
      );
      const accountStopped = stopAccount().catch((e) =>
        log.warn('stopping the account failed', { error: String(e) }),
      );
      await sessions.stopAll().catch((e) => log.error('stopping sessions failed', { error: String(e) }));
      await Promise.all([remoteStopped, accountStopped]);
      for (const hook of ctx.onStop.splice(0)) {
        try {
          await hook();
        } catch (e) {
          log.warn('stop hook failed', { error: String(e) });
        }
      }
      await new Promise<void>((resolve) => {
        ws.close();
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
