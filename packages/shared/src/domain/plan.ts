import { z } from 'zod';

export const planLevel = z.enum(['none', 'read', 'admin']);
export type PlanLevel = z.infer<typeof planLevel>;
export const planAccess = z
  .object({
    revision: z.int().nonnegative(),
    todos: planLevel,
    notes: planLevel,
    boards: z.record(z.string(), planLevel),
  })
  .strict();
export type PlanAccess = z.infer<typeof planAccess>;
export const planTags = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[^\s#]+$/),
  )
  .max(32);
export const planVersion = z.object({ id: z.uuid(), revision: z.int().nonnegative() }).strict();
export type PlanVersion = z.infer<typeof planVersion>;
export const issueSource = z
  .object({
    key: z.string().min(1).max(500),
    repo: z.string().min(1).max(300),
    number: z.int().positive(),
    url: z.url({ protocol: /^https$/ }).max(2048),
  })
  .strict();
export const planIssue = issueSource.extend({ title: z.string().trim().min(1).max(500) });
export type PlanIssue = z.infer<typeof planIssue>;
export const saveNote = planVersion.extend({ text: z.string().max(250000), tags: planTags });
export const saveTodo = saveNote.extend({ text: z.string().trim().min(1).max(500) });
const times = { createdAt: z.number(), updatedAt: z.number(), archivedAt: z.number().nullable() };
export const planNote = saveNote.extend(times);
export const planTodo = saveTodo.extend({
  ...times,
  source: issueSource.optional(),
  target: z.string().optional(),
  checkout: z.string().optional(),
  taskId: z.string().optional(),
});
export type PlanNote = z.infer<typeof planNote>;
export type PlanTodo = z.infer<typeof planTodo>;
export type NoteSummary = Omit<PlanNote, 'text'> & { title: string; preview: string };
export type PlanChange<T> = { upsert: T[]; removed: string[] };
export type PlanSection = 'todos' | 'notes';
