import type { EventTopic } from '@aieditor/shared';
import type { DaemonConfig } from '../../src/core/config.ts';
import type { DaemonContext } from '../../src/core/context.ts';
import { EventBus } from '../../src/core/events.ts';
import { createLogger } from '../../src/core/log.ts';
import { type CallerInfo, Router } from '../../src/core/router.ts';
import { PlanStore } from '../../src/modules/plan/index.ts';
import { RepoRegistry } from '../../src/modules/repos/registry.ts';
import { SettingsStore } from '../../src/modules/settings/store.ts';
import { ServerAuth } from '../../src/server/auth.ts';
import { FakeSessionRegistry } from './fakeSessions.ts';
import { tempDir } from './tmp.ts';

export const TEST_TOKEN = 'test-desktop-token';
export const desktop: CallerInfo = { role: 'desktop', clientId: 't' };
export const device: CallerInfo = { role: 'device', clientId: 'p', deviceId: 'd' };

/** A loopback, quiet daemon config on a free port, for `startDaemon` and test contexts. */
export function testConfig(dataDir: string, over: Partial<DaemonConfig> = {}): DaemonConfig {
  return {
    host: '127.0.0.1',
    port: 0,
    desktopToken: TEST_TOKEN,
    dataDir,
    uiDir: null,
    dev: false,
    allowedOrigins: [],
    version: '0.0.0-test',
    quiet: true,
    ...over,
  };
}

export interface TestContext {
  ctx: DaemonContext;
  router: Router;
  bus: EventBus;
  repos: RepoRegistry;
  settings: SettingsStore;
  sessions: FakeSessionRegistry;
  dataDir: string;
  /** Every bus event since the context was made. */
  events: Array<{ topic: EventTopic; data: unknown }>;
  /** Dispatch through the router (desktop caller unless given). */
  call(method: string, params?: unknown, caller?: CallerInfo): ReturnType<Router['dispatch']>;
}

/**
 * A complete `DaemonContext` without a server: real bus, router, repo and settings stores (loaded,
 * in a temp data dir), a `FakeSessionRegistry`, empty hook arrays. Register the modules under test
 * on `router` yourself.
 */
export async function testContext(opts: { dataDir?: string } = {}): Promise<TestContext> {
  const dataDir = opts.dataDir ?? (await tempDir());
  const log = createLogger('test', true);
  const bus = new EventBus();
  const repos = new RepoRegistry(dataDir);
  const plan = new PlanStore(dataDir, bus);
  await plan.load();
  const settings = new SettingsStore(dataDir);
  await Promise.all([repos.load(), settings.load()]);
  const sessions = new FakeSessionRegistry(bus);
  const ctx: DaemonContext = {
    plan,
    config: testConfig(dataDir),
    bus,
    log,
    repos,
    settings,
    sessions,
    httpRoutes: [],
    onStop: [],
    onStart: [],
    auth: new ServerAuth(),
  };
  // `device` below is a paired phone.
  ctx.auth.devices = { ...ctx.auth.devices, has: (id) => id === device.deviceId };
  const events: TestContext['events'] = [];
  bus.onAny((topic, data) => events.push({ topic, data }));
  const router = new Router(log);
  return {
    ctx,
    router,
    bus,
    repos,
    settings,
    sessions,
    dataDir,
    events,
    call: (method, params = {}, caller = desktop) => router.dispatch(method, params, caller),
  };
}
