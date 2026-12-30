import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PlanStore } from '../modules/plan/index.ts';
import type { RepoRegistry } from '../modules/repos/index.ts';
import type { SessionRegistry } from '../modules/sessions/registry.ts';
import type { SettingsStore } from '../modules/settings/index.ts';
import type { ServerAuth } from '../server/auth.ts';
import type { DaemonConfig } from './config.ts';
import type { EventBus } from './events.ts';
import type { Logger } from './log.ts';

/**
 * Shared services handed to every module. Keep this small: modules talk to each other
 * through these services and the event bus, not by importing each other's internals.
 */
/** Extra HTTP route (files, hooks, install). Return true when handled. */
export type HttpRoute = (req: IncomingMessage, res: ServerResponse) => Promise<boolean> | boolean;

export interface DaemonContext {
  plan: PlanStore;
  config: DaemonConfig;
  bus: EventBus;
  log: Logger;
  repos: RepoRegistry;
  settings: SettingsStore;
  /** Agent sessions, chat items, approvals (W2). See modules/sessions/registry.ts. */
  sessions: SessionRegistry;
  /** Modules push HTTP routes here; the HTTP server consults them in order. */
  httpRoutes: HttpRoute[];
  /** Modules push shutdown work here (kill children, close servers). Run once, on daemon stop. */
  onStop: Array<() => Promise<void> | void>;
  /** Modules push work that needs the listening port here. Run once, after listen (W5: remote providers). */
  onStart: Array<(info: { port: number; url: string }) => Promise<void> | void>;
  /** Origin policy, hello limits and the device authority (W5 installs `auth.devices`). */
  auth: ServerAuth;
}
