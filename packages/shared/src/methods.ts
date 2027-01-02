/**
 * The daemon API: every request a client (desktop UI or paired phone) can make.
 *
 * - `params` is a zod schema. The daemon validates every incoming request against it,
 *   because requests can come from the internet-facing remote route (D2, D17).
 * - `access` says who may call it. `desktop` methods are refused for paired devices
 *   (no editor, no shell, no settings that widen access on the phone: D6, D15).
 * - The result type is carried as a phantom type; see `MethodResult`.
 *
 * Adding a method: add it to its domain's table in `methods/`, then register a handler in the owning daemon
 * module. A new table is also composed here.
 * Methods without a handler answer `not_implemented`.
 */
import type { z } from 'zod';
import { accountMethods } from './methods/account.ts';
import { appMethods } from './methods/app.ts';
import { approvalMethods } from './methods/approvals.ts';
import { automationMethods } from './methods/automations.ts';
import { connectorMethods } from './methods/connectors.ts';
import type { MethodDef } from './methods/def.ts';
import { devserverMethods } from './methods/devserver.ts';
import { fsMethods } from './methods/fs.ts';
import { gitMethods } from './methods/git.ts';
import { hubMethods } from './methods/hub.ts';
import { knowledgeMethods } from './methods/knowledge.ts';
import { previewMethods } from './methods/preview.ts';
import { remoteMethods } from './methods/remote.ts';
import { repoMethods } from './methods/repos.ts';
import { sessionMethods } from './methods/sessions.ts';
import { settingsMethods } from './methods/settings.ts';
import { skillMethods } from './methods/skills.ts';
import { terminalMethods } from './methods/terminal.ts';
import { usageMethods } from './methods/usage.ts';
import { worktreeMethods } from './methods/worktrees.ts';

export type { Access, MethodDef } from './methods/def.ts';

export const METHODS = {
  ...appMethods,
  ...accountMethods,
  ...automationMethods,
  ...repoMethods,
  ...gitMethods,
  ...worktreeMethods,
  ...fsMethods,
  ...sessionMethods,
  ...approvalMethods,
  ...hubMethods,
  ...usageMethods,
  ...previewMethods,
  ...devserverMethods,
  ...terminalMethods,
  ...remoteMethods,
  ...settingsMethods,
  ...skillMethods,
  ...connectorMethods,
  ...knowledgeMethods,
} as const;

export type MethodName = keyof typeof METHODS;
export type MethodParams<M extends MethodName> = z.input<(typeof METHODS)[M]['params']>;
export type ParsedParams<M extends MethodName> = z.output<(typeof METHODS)[M]['params']>;
export type MethodResult<M extends MethodName> =
  (typeof METHODS)[M] extends MethodDef<z.ZodType, infer R> ? R : never;

export const isMethodName = (s: string): s is MethodName => Object.hasOwn(METHODS, s);
