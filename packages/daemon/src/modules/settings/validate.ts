import path from 'node:path';
import {
  APP_SLUG,
  APPROVAL_MODES,
  BACKEND_IDS,
  EFFORT_ID_RE,
  GITHUB_POLL_MINUTES,
  HUB_LIMITS,
  PROMPT_KEYS,
  PROMPT_TEXT_MAX,
  PROVIDER_IDS,
  PROVIDERS,
  type Settings,
} from '@aieditor/shared';
import { z } from 'zod';
import { fail } from '../../core/errors.ts';

const mode = z.enum(APPROVAL_MODES);

export const promptText = z
  .string()
  .max(PROMPT_TEXT_MAX)
  .refine((s) => s.trim().length > 0 && !s.includes('\0'), 'enter a prompt without NUL characters');
const prompt = z.object({ text: promptText, enabled: z.boolean() }).strict();

const backendEntry = z
  .object({
    enabled: z.boolean(),
    command: z
      .string()
      .min(1)
      .max(4096)
      .refine((s) => !s.includes('\0') && !/[\r\n]/.test(s), 'must be one line without NUL')
      .optional(),
    defaultMode: mode.optional(),
    defaultModel: z.string().min(1).max(200).optional(),
    defaultEffort: z.string().regex(EFFORT_ID_RE).optional(),
  })
  .strict();

const absoluteOrSibling = z.union([
  z.literal('sibling'),
  z
    .string()
    .min(1)
    .max(4096)
    .refine((s) => !s.includes('\0'), 'must not contain NUL')
    .refine(
      (s) => path.posix.isAbsolute(s) || path.win32.isAbsolute(s),
      "must be 'sibling' or an absolute path",
    ),
]);

const providerCap = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

const remoteProvider = z.enum(['tailscale', 'cloudflare']);
const hostname = z.string().min(1).max(253);
const accessEmail = z.email().max(254);
const pushRelayUrl = z
  .url()
  .max(2048)
  .refine((s) => {
    if (!URL.canParse(s)) return false;
    const url = new URL(s);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash
    );
  }, 'must be an HTTPS origin');

/** Full value of each key, as stored. */
const FULL = {
  prompts: z.object(shape(PROMPT_KEYS, prompt)).strict(),
  onboarded: z.boolean(),
  checklist: z.object({ dismissed: z.boolean(), reviewed: z.boolean(), previewed: z.boolean() }).strict(),
  theme: z.enum(['system', 'dark', 'light']),
  whileWorking: z.enum(['interrupt', 'queue']),
  defaultMode: mode,
  perProviderMode: z.object(shape(PROVIDER_IDS, mode)).partial().strict(),
  defaultProvider: z.enum(PROVIDER_IDS).nullable(),
  defaultModels: z
    .object(shape(PROVIDER_IDS, z.string().min(1).max(200)))
    .partial()
    .strict(),
  defaultEfforts: z
    .object(shape(PROVIDER_IDS, z.string().regex(EFFORT_ID_RE, 'not an effort level')))
    .partial()
    .strict(),
  backends: z.object(shape(BACKEND_IDS, backendEntry)).partial().strict(),
  providerConcurrency: z.object(shape(PROVIDER_IDS, providerCap)).partial().strict(),
  usageWarnPct: z.number().int().min(50).max(100),
  idleSleepMin: z.number().int().min(0).max(1440),
  memoryLimitMb: z.number().int().min(0).max(65536),
  memoryStopMb: z.number().int().min(0).max(262144),
  githubPollMinutes: z.int().min(GITHUB_POLL_MINUTES.min).max(GITHUB_POLL_MINUTES.max),
  autoResumeParents: z.boolean(),
  hub: z
    .object({
      maxDepth: z.number().int().min(1).max(HUB_LIMITS.maxDepth),
      maxRunningChildren: z.number().int().min(1).max(HUB_LIMITS.maxRunningChildren),
      maxRunningTotal: z.number().int().min(1).max(HUB_LIMITS.maxRunningTotal),
      maxActive: z.number().int().min(1).max(HUB_LIMITS.maxActive),
      autoArchive: z.boolean(),
      kimiAgentApproval: z.boolean(),
    })
    .strict(),
  worktreeRoot: absoluteOrSibling,
  remote: z
    .object({
      provider: remoteProvider.nullable(),
      lastProvider: remoteProvider.optional(),
      hostname: hostname.optional(),
      accessEmail: accessEmail.optional(),
      pushRelayUrl,
      openAtLogin: z.boolean().optional(),
    })
    .strict(),
} satisfies Record<keyof Settings, z.ZodType>;

function shape<K extends string, T extends z.ZodType>(keys: readonly K[], value: T): Record<K, T> {
  return Object.fromEntries(keys.map((k) => [k, value])) as Record<K, T>;
}

/** Keys of nested records: a patch deep-merges them one level and `null` deletes an entry. */
const NESTED = [
  'backends',
  'perProviderMode',
  'hub',
  'remote',
  'checklist',
  'providerConcurrency',
  'prompts',
] as const;
type Nested = (typeof NESTED)[number];
const isNested = (k: string): k is Nested => (NESTED as readonly string[]).includes(k);

/** Shape of what a client may send for a nested key (entries optional, `null` deletes). */
const PATCH_NESTED: Record<Nested, z.ZodType> = {
  prompts: FULL.prompts.partial(),
  providerConcurrency: z.object(shape(PROVIDER_IDS, providerCap.nullable())).partial().strict(),
  perProviderMode: z.object(shape(PROVIDER_IDS, mode.nullable())).partial().strict(),
  backends: z.object(shape(BACKEND_IDS, backendEntry.nullable())).partial().strict(),
  hub: z
    .object({
      maxDepth: FULL.hub.shape.maxDepth,
      maxRunningChildren: FULL.hub.shape.maxRunningChildren,
      maxRunningTotal: FULL.hub.shape.maxRunningTotal,
      maxActive: FULL.hub.shape.maxActive,
      autoArchive: FULL.hub.shape.autoArchive,
      kimiAgentApproval: FULL.hub.shape.kimiAgentApproval,
    })
    .partial()
    .strict(),
  remote: z
    .object({
      provider: FULL.remote.shape.provider,
      lastProvider: remoteProvider,
      hostname: hostname.nullable(),
      accessEmail: accessEmail.nullable(),
      pushRelayUrl,
      openAtLogin: z.boolean(),
    })
    .partial()
    .strict(),
  checklist: FULL.checklist.partial().strict(),
};

export const SETTING_KEYS = Object.keys(FULL) as Array<keyof Settings>;
const isKey = (k: string): k is keyof Settings => Object.hasOwn(FULL, k);

function describe(key: string, err: z.ZodError): string {
  const issue = err.issues[0];
  const where = issue?.path.length ? `${key}.${issue.path.join('.')}` : key;
  return `invalid value for "${where}": ${issue?.message ?? 'rejected'}`;
}

/**
 * Validate a patch against `current` and return the next settings. Unknown keys and invalid values throw
 * `bad_request` naming the key. Top-level keys replace, except NESTED keys which merge one level.
 */
export function applyPatch(current: Settings, patch: Record<string, unknown>): Settings {
  const next = structuredClone(current) as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (!isKey(key)) return fail('bad_request', `unknown setting "${key}"`, { key });
    if (isNested(key)) {
      const parsed = PATCH_NESTED[key].safeParse(value);
      if (!parsed.success) fail('bad_request', describe(key, parsed.error), { key });
      const merged: Record<string, unknown> = { ...(next[key] as Record<string, unknown>) };
      for (const [k, v] of Object.entries(parsed.data as Record<string, unknown>)) {
        const deletes =
          key === 'backends' ||
          key === 'perProviderMode' ||
          key === 'providerConcurrency' ||
          (key === 'remote' && (k === 'hostname' || k === 'accessEmail'));
        if (v === null && deletes) delete merged[k];
        else merged[k] = v;
      }
      const checked = FULL[key].safeParse(merged);
      if (!checked.success) fail('bad_request', describe(key, checked.error), { key });
      next[key] = checked.data;
    } else {
      const parsed = FULL[key].safeParse(value);
      if (!parsed.success) fail('bad_request', describe(key, parsed.error), { key });
      next[key] = parsed.data;
    }
  }
  return next as unknown as Settings;
}

// Settings writes include unchanged built-in prompts alongside custom ones.
const FOOTER_TASK_OFFER =
  'For substantial work, call get_task before starting. If there is no task, briefly offer to create one with /task at the end of your reply, even when other parents are active. If a task exists and other parents are active, suggest /task only to merge related new scope. If a task exists and you are the only active parent, offer to continue, update with /task or remove tracking with /task delete. Skip quick questions and work unrelated to an existing task. Do not interrupt work or change scope without consent.';
const PREVIOUS_TASK_OFFER =
  "For substantial work only, check get_task. If none exists, briefly offer to track this work at the end of your reply. If you're the only active parent and a task exists, offer to continue, update or remove tracking. With other active parents, suggest merging only related new scope. Mention /task to create or update and /task delete to remove tracking. Don't interrupt work or change scope without consent. Skip quick questions and unrelated work.";

const OLD_TASK_PROMPTS: Partial<Record<(typeof PROMPT_KEYS)[number], string[]>> = {
  taskOffer: [
    PREVIOUS_TASK_OFFER,
    FOOTER_TASK_OFFER,
    'Skip quick questions and small fixes. For substantial work, call get_task before starting. If there is no task, call offer_task once now with a concise title and verifiable criteria. The app asks the user in chat. Continue working without waiting. Never append a task suggestion to your response. Check get_task at milestones and record verified progress if accepted. For existing tasks, use a structured question only for related scope changes. Never change scope without consent.',
  ],
  taskCommand: [
    'The user invoked /task. Call get_task. Use the request or preceding conversation to create or update the repository task via update_task. Merge distinct scope under one clear title, retaining prior criteria and evidence. Ask only if scope is unclear. For exactly /task delete, only call delete_task after get_task. For work you carry out, keep the criteria current with verified evidence as you go. Briefly confirm the result.',
  ],
  taskProgress: [
    'For related work on the tracked task, use get_task and update_task to record verified progress and concise evidence at meaningful milestones. Preserve other work. Re-read and merge on revision conflict. Mark complete only when every criterion has supporting evidence. Leave unrelated tasks alone.',
  ],
};

/**
 * Lenient reading of a stored file: every key that is missing or no longer valid falls back to the default,
 * nested records are completed from the defaults. Never throws.
 */
export function normalizeStored(stored: unknown, defaults: Settings): Settings {
  const settings = structuredClone(defaults);
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return settings;
  const out = settings as unknown as Record<string, unknown>;
  for (const key of SETTING_KEYS) {
    let v = (stored as Record<string, unknown>)[key];
    if (v === undefined) continue;
    if (key === 'prompts' && typeof v === 'object' && v !== null) {
      // Keep each valid customization when a file predates a prompt or one entry is damaged.
      for (const name of PROMPT_KEYS) {
        const entry = prompt.safeParse((v as Record<string, unknown>)[name]);
        if (!entry.success) continue;
        if (OLD_TASK_PROMPTS[name]?.includes(entry.data.text)) entry.data.text = defaults.prompts[name].text;
        settings.prompts[name] = entry.data;
      }
      continue;
    }
    if ((key === 'hub' || key === 'remote') && typeof v === 'object' && v !== null) {
      const old = v as Record<string, unknown>;
      // Settings files also persist the built-in relay. Leave self-hosted origins alone.
      if (
        key === 'remote' &&
        old.pushRelayUrl === `https://${APP_SLUG}-push-relay.taskie-backend.workers.dev`
      ) {
        v = { ...old, pushRelayUrl: defaults.remote.pushRelayUrl };
      }
      // Files written before the tree limit existed still carry the old default of 4 children:
      // that was never the user's pick, so it moves up to the new default.
      if (key === 'hub' && old.maxRunningTotal === undefined && old.maxRunningChildren === 4) {
        v = { ...old, maxRunningChildren: defaults.hub.maxRunningChildren };
      }
      v = { ...(defaults[key] as object), ...(v as object) };
    }
    const parsed = FULL[key].safeParse(v);
    if (parsed.success) out[key] = parsed.data;
  }
  // Older files stored one preferred model and effort per provider. Keep them on its primary harness.
  for (const provider of PROVIDER_IDS) {
    const backend = PROVIDERS[provider].backends[0];
    const defaultModel = settings.defaultModels[provider];
    const defaultEffort = settings.defaultEfforts[provider];
    if (!backend || (!defaultModel && !defaultEffort)) continue;
    settings.backends[backend] = {
      enabled: true,
      ...(defaultModel ? { defaultModel } : {}),
      ...(defaultEffort ? { defaultEffort } : {}),
      ...settings.backends[backend],
    };
  }
  settings.defaultModels = {};
  settings.defaultEfforts = {};
  return settings;
}
