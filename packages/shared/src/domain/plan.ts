import { z } from 'zod';
import { plainText, singleLine } from './text.ts';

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
export const githubRepo = z
  .string()
  .max(200)
  .regex(/^[\w-]+\/[\w.-]+$/)
  .refine((name) => !['.', '..'].includes(name.split('/')[1] ?? ''));
export const issueSource = z
  .object({
    trust: z.literal('untrusted').default('untrusted'),
    key: z
      .string()
      .max(500)
      .regex(/^github\.com:[\w+=/-]+$/),
    repo: githubRepo,
    number: z.int().positive(),
    url: z.url({ protocol: /^https$/ }).max(2048),
  })
  .strict();
// Keep direction controls and hidden instructions visible in plain text and tool output.
export function visibleIssueText(value: string) {
  return value
    .replace(/[\r\n\t\u2028\u2029]+/gu, ' ')
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Default_Ignorable_Code_Point}]/gu, (c) =>
      c === '\ufe0e' || c === '\ufe0f'
        ? c
        : '[U+' + c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0') + ']',
    );
}
// A single long title or expanded control sequence must not stall an entire feed.
export function clippedIssueText(raw: string, limit: number) {
  const text = visibleIssueText(raw).trim();
  if (text.length <= limit) return text;
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}
export const planIssue = issueSource
  .extend({
    title: z
      .string()
      .max(4096)
      .transform((raw) => clippedIssueText(raw, 500))
      .pipe(z.string().min(1)),
  })
  .refine(
    (i) => i.url.toLowerCase() === ('https://github.com/' + i.repo + '/issues/' + i.number).toLowerCase(),
  );
export type PlanIssue = z.infer<typeof planIssue>;
/**
 * The optional repository link of a note or to-do. Omitted on an update keeps the stored link, `null`
 * unlinks it, and an item created without one starts unlinked (personal).
 */
export const planRepoLink = z.string().min(1).max(200).nullable();
export const saveNote = planVersion.extend({
  text: z.string().max(250000).overwrite(plainText),
  tags: planTags,
  repoId: planRepoLink.optional(),
});
export const saveTodo = saveNote.extend({ text: z.string().overwrite(singleLine).min(1).max(500) });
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
/** A note's row in a list: its first two lines with text. */
export function noteSummary({ text, ...note }: PlanNote): NoteSummary {
  const [title, preview] = plainText(text)
    .trim()
    .split(/\n\s*/, 2)
    .map((line) => line.trimEnd());
  return { ...note, title: title?.slice(0, 120) || 'Untitled', preview: preview?.slice(0, 180) ?? '' };
}
export type PlanChange<T> = { upsert: T[]; removed: string[] };
export type PlanSection = 'todos' | 'notes';

// The UI previews the same first-wins policy that the writer rechecks inside its queue.
export function unseenImports<T extends { key: string }>(
  rows: readonly T[],
  known: Iterable<string | undefined>,
) {
  const seen = new Set(known);
  return rows.filter(({ key }) => {
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
export const GITHUB_POLL_MINUTES = { min: 5, max: 1440, default: 60 } as const;
export const issueFeed = z.strictObject({
  repo: githubRepo,
  enabledAt: z.int().nonnegative(),
  lastSync: z.int().nonnegative().nullable(),
  added: z.int().nonnegative(),
});
export type IssueFeed = z.infer<typeof issueFeed>;
export type IssueSync = IssueFeed & { busy: boolean; error?: string };
