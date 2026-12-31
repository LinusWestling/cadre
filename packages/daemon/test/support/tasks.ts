import type { HubToolName, SessionTask } from '@aieditor/shared';
import { registerHub } from '../../src/modules/hub/index.ts';
import { registerSessions } from '../../src/modules/sessions/index.ts';
import { LiveSessionRegistry } from '../../src/modules/sessions/live.ts';
import { createWorktreeService } from '../../src/modules/worktrees/index.ts';
import { testContext } from './context.ts';
import { fakeBackend } from './fakeBackend.ts';

/** A daemon with real sessions, task storage and hub tools. No CLI starts. */
export async function taskRig() {
  const t = await testContext();
  const { ctx, bus, dataDir, settings, router } = t;
  const deps = { dataDir, bus, settings, log: ctx.log, env: () => ({}) };
  const open = async () => {
    const reg = new LiveSessionRegistry(deps);
    await reg.load();
    const fake = fakeBackend();
    reg.registerBackend(fake.backend);
    return { reg, fake };
  };
  const first = await open();
  ctx.sessions = first.reg;
  registerSessions(router, ctx, { newWorktree: async () => dataDir });
  const hub = registerHub(router, ctx, { worktrees: createWorktreeService(ctx) });
  hub.setPort(4920);
  const req = { repoId: 'r', cwd: dataDir, provider: 'codex', backend: 'codex-acp' } as const;
  return {
    ...t,
    ...first,
    req,
    /** Another start of the daemon on the same data. */
    restart: open,
    tool: (id: string, name: string, args: object) => hub.service.callTool(id, name as HubToolName, args),
    stop: async () => {
      hub.service.dispose();
      await first.reg.stopAll();
    },
  };
}

export const active = (reg: LiveSessionRegistry, repoId = 'r'): SessionTask[] =>
  reg.listTasks().active.flatMap((t) => (t.repoId === repoId ? [t.task] : []));
