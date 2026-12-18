/** App settings. */
import { z } from 'zod';
import { PROMPT_KEYS, PROMPT_TEXT_MAX, type PromptProposal } from '../assistantPrompts.ts';
import type { Settings } from '../domain/system.ts';
import { def } from './def.ts';
import { empty } from './schemas.ts';

export const settingsMethods = {
  'settings.get': def<Settings>()(empty, 'device'),
  'settings.set': def<Settings>()(
    z
      .object({
        patch: z.record(z.string(), z.unknown()),
        expectedPrompts: z
          .partialRecord(
            z.enum(PROMPT_KEYS),
            z.object({ enabled: z.boolean(), text: z.string().max(PROMPT_TEXT_MAX) }).strict(),
          )
          .optional(),
      })
      .strict()
      .refine(({ patch, expectedPrompts }) => {
        if (!('prompts' in patch)) return !expectedPrompts;
        const edits = patch.prompts;
        return (
          !!expectedPrompts &&
          !!edits &&
          typeof edits === 'object' &&
          Object.keys(edits).length === Object.keys(expectedPrompts).length &&
          Object.keys(edits).every((key) => Object.hasOwn(expectedPrompts, key))
        );
      }, 'Supply the original prompts for each changed key.'),
    'desktop',
  ),
  'settings.prompt.list': def<PromptProposal[]>()(empty, 'desktop'),
  'settings.prompt.respond': def<null>()(
    z.object({ requestId: z.uuid(), decision: z.enum(['apply', 'reject']) }).strict(),
    'desktop',
  ),
} as const;
