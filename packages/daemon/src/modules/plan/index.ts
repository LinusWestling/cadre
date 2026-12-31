import { PERSONAL_BOARD } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import type { Router } from '../../core/router.ts';
import { mainTaskRepo } from '../sessions/index.ts';
import { type IssueReader, issueSync } from './sync.ts';

export { pollImports } from './pollImports.ts';
export { PlanStore } from './store.ts';

export function registerPlan(router: Router, ctx: DaemonContext, read: IssueReader) {
  const { plan, sessions, repos } = ctx;
  const root = async (repoId: string) => mainTaskRepo(repoId, (await repos.requireLocation(repoId)).path);
  router.register('plan.boardRoot', (p) => root(p.repoId));
  const sync = issueSync(ctx, read);
  router.register('plan.syncStatus', sync.status);
  router.register('plan.syncIssues', sync.change);
  router.register('plan.access', () => plan.access);
  router.register('plan.setAccess', (p) => {
    if (p.repoId === PERSONAL_BOARD) return fail('forbidden', 'Personal tasks cannot be shared.');
    return plan.setAccess(p);
  });
  router.register('plan.listTodos', () => plan.todos());
  router.register('plan.saveTodo', (p) => plan.save('todos', p));
  router.register('plan.archiveTodo', (p) => plan.archive('todos', p));
  router.register('plan.deleteTodos', (p) => plan.purge('todos', p.items));
  router.register('plan.importIssues', (p) => plan.importIssues(p));
  router.register('plan.promote', async (p) => {
    // A durable pending promotion already has a verified owner. A removed checkout
    // must not strand the to-do. The write queue still checks the exact target.
    const item = plan.todos().find((t) => t.id === p.id);
    if (item?.target && p.repoId === item.target) return plan.promote(p, sessions, false, item.checkout);
    return plan.promote(
      { ...p, repoId: p.repoId ? await root(p.repoId) : PERSONAL_BOARD },
      sessions,
      false,
      p.repoId,
    );
  });
  router.register('plan.listNotes', (p) => plan.notes(p.query));
  router.register('plan.readNote', (p) => plan.readNote(p.id));
  router.register('plan.saveNote', (p) => plan.save('notes', p));
  router.register('plan.archiveNote', (p) => plan.archive('notes', p));
  router.register('plan.deleteNotes', (p) => plan.purge('notes', p.items));
}
