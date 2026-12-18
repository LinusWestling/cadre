import type { DaemonContext } from '../../core/context.ts';
import type { Router } from '../../core/router.ts';
import { registerFirstRun } from './discover.ts';

export { SettingsStore } from './store.ts';

/** settings.get/set, plus the first-run `repo.discover` (the repos module is scaffold-owned). */
export function registerSettings(router: Router, ctx: DaemonContext): void {
  ctx.settings.onProposalsChanged = (proposals) => ctx.bus.emit('settings.prompt.changed', proposals);
  router.register('settings.prompt.list', () => ctx.settings.proposals());
  router.register('settings.prompt.respond', async ({ requestId, decision }) => {
    const next = await ctx.settings.respondPrompt(requestId, decision);
    if (next) ctx.bus.emit('settings.changed', next);
    return null;
  });
  router.register('settings.get', () => ctx.settings.get());
  router.register('settings.set', async ({ patch, expectedPrompts }) => {
    const next = await ctx.settings.patch(patch, expectedPrompts);
    ctx.bus.emit('settings.changed', next);
    return next;
  });
  // The phone may switch this one setting (D39); everything else stays desktop-only.
  router.register('hub.kimiAgentApproval.set', async ({ enabled }) => {
    const next = await ctx.settings.patch({ hub: { kimiAgentApproval: enabled } });
    ctx.bus.emit('settings.changed', next);
    return next;
  });
  registerFirstRun(router, ctx);
}
