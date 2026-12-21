import { expect, it, vi } from 'vitest';
import { ClaudeNativeBackend } from '../src/modules/agents/claude-native/backend.ts';
import { HookRouter } from '../src/modules/agents/claude-native/hooks.ts';
import { registerHub } from '../src/modules/hub/index.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { hubEnvelope } from '../src/modules/sessions/registry.ts';
import { TerminalService } from '../src/modules/terminal/service.ts';
import { createWorktreeService } from '../src/modules/worktrees/index.ts';
import { FakePty } from './claude-native-helpers.ts';
import { testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { fakeBackend } from './support/fakeBackend.ts';

async function boot(saved?: string) {
  const { ctx, bus, dataDir, settings, router } = await testContext(saved ? { dataDir: saved } : {});
  const { log } = ctx;
  const reg = new LiveSessionRegistry({ dataDir, bus, settings, log, env: () => ({}) });
  await reg.load();
  const codex = fakeBackend();
  const claude = new ClaudeNativeBackend({
    terminals: new TerminalService(bus, log),
    hooks: new HookRouter(log),
    log,
    dataDir,
    baseUrl: () => 'http://127.0.0.1:4920',
    resolveLaunch: () => ({ command: 'claude', args: [], mock: true }),
    spawn: () => new FakePty(),
    timing: { rewakePollMs: 5 },
  });
  reg.registerBackend(codex.backend);
  reg.registerBackend(claude);
  ctx.sessions = reg;
  const hub = registerHub(router, ctx, { worktrees: createWorktreeService(ctx) });
  return {
    reg,
    hub,
    dataDir,
    codex,
    claude,
    async close() {
      await hub.service.dispose();
      await reg.stopAll();
    },
  };
}

it.each([false, true])(
  'a late Claude wake takes the full report once after child archive (restart: %s)',
  async (restart) => {
    let app = await boot();
    try {
      const { reg, hub, dataDir, codex, claude } = app;
      const req = { repoId: 'r', cwd: dataDir };
      const parent = await reg.create({ ...req, provider: 'claude', backend: 'claude-native' });
      await reg.waitFor(parent.id, ['idle']);
      await new Promise((resolve) => setImmediate(resolve));
      expect(await reg.sleep(parent.id, 'asleep')).toBe(true);
      const child = await reg.create({ ...req, provider: 'codex', origin: 'hub', parentId: parent.id });
      await reg.waitFor(child.id, ['idle']);
      codex.lives[0]!.sink.state('running');
      const text = `# Result\n${'x'.repeat(9765)}`;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const sending = hub.service.callTool(child.id, 'report_to_parent', { done: true, text });
      await reg.waitFor(parent.id, ['starting']);
      await reg.waitFor(parent.id, ['idle']);
      const session = claude.session(parent.id)!;
      const signal = new AbortController().signal;
      await session.onHook({ hook_event_name: 'SessionStart', source: 'resume' }, signal);
      await vi.advanceTimersByTimeAsync(120_001);
      await expect(sending).resolves.toMatchObject({ queued: true, delivered: false });
      codex.lives[0]!.sink.state('idle');
      await reg.waitFor(child.id, ['done']);
      expect(reg.get(child.id)?.archived).toBe(true);
      vi.useRealTimers();
      if (restart) {
        await app.close();
        app = await boot(dataDir);
        app.hub.service.start();
        await eventually(() => app.reg.get(parent.id)?.state === 'idle');
        await app.claude
          .session(parent.id)!
          .onHook({ hook_event_name: 'SessionStart', source: 'resume' }, signal);
      }
      const awake = app.claude.session(parent.id)!;
      expect(await awake.onRewake(signal)).toBe(hubEnvelope(child, text));
      expect(app.reg.get(parent.id)?.state).toBe('running');
      await app.reg.retry(parent.id);
      expect(await awake.onRewake(signal)).toBeNull();
      expect(app.reg.items(parent.id).filter((i) => i.kind === 'hub')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      await app.close();
    }
  },
);
