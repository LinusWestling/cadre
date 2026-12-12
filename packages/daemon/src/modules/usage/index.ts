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
 * Shutdown stops the watchers and waits for active account probes to finish.
 */
const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];
const running = new Set<() => Promise<void>>();

export async function stopUsage(): Promise<void> {
  const stopped = [...running].map((stop) => stop());
  running.clear();
  await Promise.all(stopped);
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
        {
          at: startedAt,
          keepLimit: true,
        },
      ),
    async () => {
      await store.refreshLogin();
      return store.build('minimax').login.status === 'signed-in';
    },
  );

  ctx.sessions.setUsageListener((session, raw) => {
    // A turn may have moved the account's numbers.
    if (session.provider === 'codex' || session.provider === 'kimi' || session.provider === 'minimax')
      void account.read(session.provider);
    const report = readAcpUsage(raw, session.backend);
    if (report?.limitHit && session.origin === 'hub') void account.refresh();
    if (report)
      store.report({ sessionId: session.id, provider: session.provider, backend: session.backend }, report);
  });

  // Files of a session that did not exist yet start counting once it does; removed ones stop.
  const offBus = ctx.bus.onAny((topic) => {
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
  if (ctx.sessions.list().some((s) => s.state === 'paused')) void account.refresh();

  running.add(async () => {
    offBus();
    watcher.stop();
    await account.stop();
    store.dispose();
  });

  ctx.onStop.push(stopUsage);

  router.register('usage.snapshot', () => {
    // Answer at once; account limits follow as `usage.updated`.
    void account.refresh();
    return store.snapshot();
  });
  router.register('usage.refresh', async () => {
    // Re-read what is on disk, re-probe login and ask the CLIs for account limits again.
    await Promise.all([watcher.rescan(), store.refreshLogin(true), account.refresh(true)]);
    return store.snapshot();
  });
  return store;
}
