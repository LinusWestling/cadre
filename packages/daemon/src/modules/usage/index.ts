import { PROVIDERS, type ProviderId } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import type { Router } from '../../core/router.ts';
import { resolveAccountLaunch } from '../agents/launch.ts';
import { ACCOUNT_BACKEND, AccountUsage, type LaunchFor } from './account.ts';
import { readAcpUsage } from './acp.ts';
import { ClaudeStatusLineWatcher } from './claude-watcher.ts';
import { ensureShim } from './statuslineShim.ts';
import { type Clock, UsageStore } from './store.ts';

export { readAcpUsage } from './acp.ts';
export { claudeStatusLineSetting, parseClaudeStatusLine } from './claude-statusline.ts';
export { type UsageEnvelope, usageEnvelopeSchema } from './envelope.ts';
export { parseUsageLimit } from './limit.ts';
export { ensureShim, STATUSLINE_SHIM_SOURCE } from './statuslineShim.ts';
export { type Clock, UsageStore } from './store.ts';

/**
 * Per-provider usage/limits readers (D30, D35). Report only what a CLI reports; unavailable → available:false.
 *
 * Owner: W7. Methods: usage.snapshot, usage.refresh. Event: usage.updated. See README.md.
 * The daemon stop hook releases the watcher, timers and account probes.
 */
const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];
const running = new Set<() => Promise<void>>();

export async function stopUsage(): Promise<void> {
  await Promise.all([...running].map((stop) => stop()));
}

export function registerUsage(
  router: Router,
  ctx: DaemonContext,
  opts: { clock?: Clock; accountLaunch?: LaunchFor } = {},
): UsageStore {
  const store = new UsageStore(ctx.sessions, ctx.bus, opts.clock);
  const watcher = new ClaudeStatusLineWatcher(ctx.config.dataDir, store, ctx.sessions);
  const account = new AccountUsage(
    opts.accountLaunch ??
      ((p) => resolveAccountLaunch(p, ctx.settings.get().backends[ACCOUNT_BACKEND[p]]?.command)),
    ctx.config.dataDir,
    (provider, report, startedAt) =>
      store.report(
        { sessionId: `account:${provider}`, provider, backend: ACCOUNT_BACKEND[provider] },
        report,
        { at: startedAt },
      ),
    async () => {
      await store.refreshLogin();
      const { status } = store.build('minimax').login;
      return status === 'unknown' ? null : status === 'signed-in';
    },
    (provider) => (provider === 'claude' ? store.windowsAt(provider) : undefined),
  );

  ctx.sessions.setUsageListener((session, raw) => {
    const report = readAcpUsage(raw, session.backend, store.clock.now());
    if (!report) return;
    store.report({ sessionId: session.id, provider: session.provider, backend: session.backend }, report);
    if (report.limitHit && session.origin === 'hub') void account.refresh();
    else if (report.context) {
      const provider = session.provider;
      if (provider === 'codex' || provider === 'kimi' || provider === 'minimax') void account.read(provider);
    }
  });

  // Files of a session that did not exist yet start counting once it does; removed ones stop.
  const offBus = ctx.bus.onAny((topic, data) => {
    if (topic === 'session.removed') void watcher.forget((data as { sessionId: string }).sessionId);
    if (topic === 'session.created' || topic === 'session.removed')
      for (const p of PROVIDER_IDS) store.changed(p);
  });

  try {
    ensureShim(ctx.config.dataDir);
  } catch (e) {
    ctx.log.warn('usage: could not write the status-line shim', { error: String(e) });
  }
  void watcher.start().catch((e) => ctx.log.warn('usage: status-line watcher failed', { error: String(e) }));
  void store.refreshLogin();

  const stop = async () => {
    running.delete(stop);
    ctx.sessions.setUsageListener(() => {});
    offBus();
    watcher.stop();
    await account.stop();
    store.dispose();
  };
  running.add(stop);
  ctx.onStop.push(stop);

  router.register('usage.snapshot', () => store.snapshot());
  router.register('usage.refresh', async () => {
    // Re-read what is on disk, re-probe login and ask the CLIs for account limits again.
    await Promise.all([watcher.rescan(), store.refreshLogin(true), account.refresh(true)]);
    return store.snapshot();
  });
  void account.refresh();
  return store;
}
