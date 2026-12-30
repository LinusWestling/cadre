import type { DaemonContext } from '../../core/context.ts';
import type { Router } from '../../core/router.ts';
import { mainTaskRepo } from '../sessions/index.ts';

export { PlanStore } from './store.ts';

export function registerPlan(router: Router, { plan, onStop, sessions, repos }: DaemonContext) {
  const root = async (repoId: string) => mainTaskRepo(repoId, (await repos.requireLocation(repoId)).path);
  router.register('plan.boardRoot', (p) => root(p.repoId));
  onStop.push(() => plan.drain());
  router.register('plan.access', () => plan.access);
  router.register('plan.setAccess', (p) => plan.setAccess(p));
  router.register('plan.listTodos', () => plan.todos());
  router.register('plan.saveTodo', (p) => plan.save('todos', p));
  router.register('plan.archiveTodo', (p) => plan.archive('todos', p));
  router.register('plan.deleteTodos', (p) => plan.purge('todos', p.items));
  router.register('plan.importIssues', (p) => plan.importIssues(p));
  router.register('plan.promote', async (p) =>
    plan.promote({ ...p, repoId: await root(p.repoId) }, sessions, false, p.repoId),
  );
  router.register('plan.listNotes', (p) => plan.notes(p.query));
  router.register('plan.readNote', (p) => plan.readNote(p.id));
  router.register('plan.saveNote', (p) => plan.save('notes', p));
  router.register('plan.archiveNote', (p) => plan.archive('notes', p));
  router.register('plan.deleteNotes', (p) => plan.purge('notes', p.items));
}
