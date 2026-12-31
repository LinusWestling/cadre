import { z } from 'zod';
import {
  githubRepo,
  type IssueSync,
  type NoteSummary,
  type PlanAccess,
  type PlanNote,
  type PlanTodo,
  planIssue,
  planLevel,
  planRepoLink,
  planVersion,
  saveNote,
  saveTodo,
} from '../domain/plan.ts';
import { def } from './def.ts';
import { empty } from './schemas.ts';

const archive = planVersion.extend({ archived: z.boolean() });
const purge = z.object({ confirm: z.literal(true), items: z.array(planVersion).min(1) }).strict();
export const planMethods = {
  'plan.boardRoot': def<string>()(z.object({ repoId: z.string().min(1) }).strict(), 'desktop'),
  'plan.access': def<PlanAccess>()(empty, 'desktop'),
  'plan.setAccess': def<PlanAccess>()(
    z
      .object({
        revision: z.int().nonnegative(),
        repoId: z.string().min(1).optional(),
        board: planLevel,
        todos: planLevel,
        notes: planLevel,
      })
      .strict(),
    'desktop',
  ),
  'plan.listTodos': def<PlanTodo[]>()(empty, 'device'),
  'plan.saveTodo': def<PlanTodo>()(saveTodo, 'device'),
  'plan.archiveTodo': def<PlanTodo>()(archive, 'device'),
  'plan.deleteTodos': def<null>()(purge, 'desktop'),
  'plan.syncStatus': def<IssueSync[]>()(empty, 'desktop'),
  'plan.syncIssues': def<null>()(
    z.strictObject({ repo: githubRepo, action: z.enum(['enable', 'disable', 'now']) }),
    'desktop',
  ),
  'plan.importIssues': def<{ added: number; skipped: number }>()(
    z.object({ issues: z.array(planIssue).min(1).max(500), repoId: planRepoLink.optional() }).strict(),
    'desktop',
  ),
  'plan.promote': def<{ taskId: string }>()(planVersion.extend({ repoId: z.string().max(64) }), 'device'),
  'plan.listNotes': def<NoteSummary[]>()(
    z.object({ query: z.string().max(500).optional() }).strict(),
    'device',
  ),
  'plan.readNote': def<PlanNote>()(z.object({ id: z.uuid() }).strict(), 'device'),
  'plan.saveNote': def<PlanNote>()(saveNote, 'device'),
  'plan.archiveNote': def<PlanNote>()(archive, 'device'),
  'plan.deleteNotes': def<null>()(purge, 'device'),
} as const;
