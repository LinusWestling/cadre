import { z } from 'zod';
import { APPROVAL_MODES, BACKEND_IDS, EFFORT_ID_RE, PROVIDER_IDS, PROVIDERS } from './agents.ts';
import { CONNECTOR_NAME_RE } from './connectors.ts';

const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'time must be HH:MM on the 24-hour clock');
export const automationInput = z
  .object({
    name: z.string().trim().min(1).max(100),
    prompt: z.string().trim().min(1).max(16000),
    repoId: z.string().min(1).max(256),
    provider: z.enum(PROVIDER_IDS),
    backend: z.enum(BACKEND_IDS).optional(),
    model: z.string().min(1).max(100).optional(),
    effort: z.string().regex(EFFORT_ID_RE).optional(),
    /** Absent: runs follow the default approval mode from Settings. */
    mode: z.enum(APPROVAL_MODES).optional(),
    enabled: z.boolean(),
    schedule: z
      .object({
        kind: z.enum(['interval', 'daily', 'weekly', 'monthly']),
        hours: z.number().int().min(1).max(720),
        time: clockTime,
        day: z.number().int().min(1).max(28),
      })
      .strict()
      .refine((s) => s.kind !== 'weekly' || s.day <= 7),
    /** The MCP server the work is about, by its exact name in Integrations. */
    integration: z.string().regex(CONNECTOR_NAME_RE).optional(),
  })
  .strict()
  .refine(({ provider, backend }) => !backend || PROVIDERS[provider].backends.includes(backend), {
    path: ['backend'],
    message: 'Choose a backend for the selected agent.',
  });
export type AutomationInput = z.infer<typeof automationInput>;
export type Automation = AutomationInput & { id: string; nextAt: number; revision: number };

export const WEEKDAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

/** What each kind of schedule needs. The fields an agent sends for another kind are refused, not ignored. */
const SCHEDULE_FIELDS = {
  hours: ['hours'],
  day: ['time'],
  week: ['weekday', 'time'],
  month: ['day', 'time'],
} as const;

/**
 * What an agent fills in to propose an automation. Everything the user has to decide is required and has no
 * default, so a missing answer is an error the agent sees and not a guess the user has to spot. Flat on purpose:
 * unions make a tool schema several times larger, and some CLIs drop the largest tools.
 */
export const automationRequestInput = z
  .object({
    name: z.string().trim().min(1).max(100),
    /** The whole instruction for each run: a run starts a fresh chat that knows nothing of this one. */
    prompt: z.string().trim().min(1).max(16000),
    schedule: z
      .object({
        every: z.enum(['hours', 'day', 'week', 'month']),
        hours: z.number().int().min(1).max(720).optional(),
        weekday: z.enum(WEEKDAYS).optional(),
        day: z.number().int().min(1).max(28).optional(),
        time: clockTime.optional(),
      })
      .strict()
      .superRefine((s, ctx) => {
        const needed: readonly string[] = SCHEDULE_FIELDS[s.every];
        for (const field of ['hours', 'weekday', 'day', 'time'] as const) {
          if (needed.includes(field) === (s[field] !== undefined)) continue;
          const message = needed.includes(field)
            ? 'missing, ask the user'
            : `not used with every: ${s.every}`;
          ctx.addIssue({ code: 'custom', path: [field], message });
        }
      }),
    provider: z.enum(PROVIDER_IDS),
    model: z.string().min(1).max(100).optional(),
    effort: z.string().regex(EFFORT_ID_RE).optional(),
    /** `default` follows Settings → Approvals. */
    mode: z.enum([...APPROVAL_MODES, 'default']),
    /** The MCP server the work needs, by its name in list_automations. */
    integration: z.string().regex(CONNECTOR_NAME_RE).optional(),
  })
  .strict();
export type AutomationRequestInput = z.infer<typeof automationRequestInput>;

/** An agent's draft, waiting for the user in the chat it came from. */
export interface AutomationProposal {
  id: string;
  sessionId: string;
  input: AutomationInput;
}

const SCHEDULE_KINDS = { hours: 'interval', day: 'daily', week: 'weekly', month: 'monthly' } as const;

/** The draft as the editor would hold it. */
export function proposedAutomation(repoId: string, request: AutomationRequestInput): AutomationInput {
  const { schedule: s, mode, ...rest } = request;
  return automationInput.parse({
    ...rest,
    repoId,
    enabled: true,
    schedule: {
      kind: SCHEDULE_KINDS[s.every],
      hours: s.hours ?? 6,
      time: s.time ?? '08:00',
      day: s.weekday ? WEEKDAYS.indexOf(s.weekday) + 1 : (s.day ?? 1),
    },
    ...(mode === 'default' ? {} : { mode }),
  });
}

export function cadence(s: AutomationInput['schedule']) {
  switch (s.kind) {
    case 'interval':
      return s.hours === 1 ? 'Every hour' : `Every ${s.hours} hours`;
    case 'daily':
      return `Every day at ${s.time}`;
    case 'weekly':
      return `${WEEKDAYS[s.day - 1]}s at ${s.time}`;
    case 'monthly':
      return `Monthly on day ${s.day} at ${s.time}`;
  }
}

export interface AutomationRun {
  id: string;
  automationId: string;
  at: number;
  status: 'starting' | 'started' | 'failed';
  /** Why no session started. */
  problem?: string;
  /** The session the run started. Its own state says whether it is working, waiting or finished. */
  sessionId?: string;
}
export interface AutomationState {
  jobs: Automation[];
  runs: AutomationRun[];
}

/** What a run asks the agent. It has every integration that is on; the picked one is where it starts. */
export function automationPrompt({ prompt, integration }: Pick<AutomationInput, 'prompt' | 'integration'>) {
  return integration
    ? `${prompt}\n\nStart with the ${integration} MCP server. Use your other tools if you need them.`
    : prompt;
}

/** Interval schedules use elapsed hours. Calendar schedules use the daemon's local clock. */
export function nextAutomationTime(
  s: AutomationInput['schedule'],
  now: number,
  existing?: Automation,
): number {
  // Editing only the prompt must not move an active deadline.
  if (existing?.enabled && existing.schedule.kind === s.kind) {
    const old = existing.schedule;
    if (
      s.kind === 'interval'
        ? old.hours === s.hours
        : old.time === s.time && (s.kind === 'daily' || old.day === s.day)
    )
      return existing.nextAt;
  }
  if (s.kind === 'interval') return now + s.hours * 3600000;
  const d = new Date(now);
  const h = Number(s.time.slice(0, 2)),
    m = Number(s.time.slice(3));
  if (s.kind === 'weekly') d.setDate(d.getDate() + s.day - (d.getDay() || 7));
  if (s.kind === 'monthly') d.setDate(s.day);
  d.setHours(h, m, 0, 0);
  if (d.getTime() <= now) {
    if (s.kind === 'monthly') d.setMonth(d.getMonth() + 1);
    else d.setDate(d.getDate() + (s.kind === 'weekly' ? 7 : 1));
    d.setHours(h, m, 0, 0);
  }
  return d.getTime();
}
