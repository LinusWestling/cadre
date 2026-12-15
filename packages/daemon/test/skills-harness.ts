import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  envVar,
  type MethodName,
  type MethodParams,
  type MethodResult,
  type RpcError,
} from '@aieditor/shared';
import type { DaemonContext } from '../src/core/context.ts';
import type { Router } from '../src/core/router.ts';
import { registerModules } from '../src/modules/index.ts';
import { testContext } from './support/context.ts';

export interface Harness {
  ctx: DaemonContext;
  router: Router;
  /** Isolated HOME (`<APP>_HOME_OVERRIDE`). */
  home: string;
  claudeDir: string;
  dataDir: string;
  events: Array<{ topic: string; data: unknown }>;
  call<M extends MethodName>(
    method: M,
    params?: MethodParams<M>,
    role?: 'desktop' | 'device',
  ): Promise<{ ok: true; result: MethodResult<M> } | { ok: false; error: RpcError }>;
  /** Call and return the result, throwing the RPC error otherwise. */
  rpc<M extends MethodName>(method: M, params?: MethodParams<M>): Promise<MethodResult<M>>;
  cleanup(): Promise<void>;
}

const SAVED = ['HOME_OVERRIDE', 'DISCOVER_ROOTS'].map(envVar).concat('CLAUDE_CONFIG_DIR');

/** Daemon modules wired to temp dirs with an isolated HOME and Claude config dir. No server, no network. */
export async function makeHarness(): Promise<Harness> {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aieditor-w7-')));
  const home = path.join(base, 'home');
  const claudeDir = path.join(home, '.claude');
  const dataDir = path.join(base, 'data');
  await mkdir(home, { recursive: true });
  const saved = Object.fromEntries(SAVED.map((k) => [k, process.env[k]]));
  process.env[envVar('HOME_OVERRIDE')] = home;
  process.env.CLAUDE_CONFIG_DIR = claudeDir;
  delete process.env[envVar('DISCOVER_ROOTS')];

  const { ctx, router, events } = await testContext({ dataDir });
  const { stopRemote } = registerModules(router, ctx);
  const call: Harness['call'] = async (method, params, role = 'desktop') =>
    (await router.dispatch(method, params ?? {}, { role, clientId: 't' })) as never;
  return {
    ctx,
    router,
    home,
    claudeDir,
    dataDir,
    events,
    call,
    rpc: async (method, params) => {
      const r = await call(method, params);
      if (!r.ok) throw Object.assign(new Error(r.error.message), { code: r.error.code });
      return r.result;
    },
    cleanup: async () => {
      // As the daemon's stop(): without this, whatever the modules started outlives the test run. Every
      // step runs even when one fails; the first failure is reported at the end.
      const errors: unknown[] = [];
      for (const stop of [stopRemote, ...ctx.onStop.splice(0)]) {
        try {
          await stop();
        } catch (e) {
          errors.push(e);
        }
      }
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await rm(base, { recursive: true, force: true });
      if (errors.length) throw errors[0];
    },
  };
}

/** Write `<root>/<name>/SKILL.md` with the given file text. */
export async function writeSkill(root: string, name: string, text: string): Promise<string> {
  const dir = path.join(root, name);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'SKILL.md'), text);
  return dir;
}

export const skillText = (name: string, description = 'Does a thing', extra = ''): string =>
  `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\nBody\n`;
