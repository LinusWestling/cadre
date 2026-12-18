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
        expectedPrompt: z
          .object({ key: z.enum(PROMPT_KEYS), enabled: z.boolean(), text: z.string().max(PROMPT_TEXT_MAX) })
          .strict()
          .optional(),
      })
      .strict()
      .refine(({ patch, expectedPrompt }) => {
        if (!('prompts' in patch)) return !expectedPrompt;
        const edits = patch.prompts;
        return (
          !!expectedPrompt &&
          !!edits &&
          typeof edits === 'object' &&
          Object.keys(edits).length === 1 &&
          Object.hasOwn(edits, expectedPrompt.key)
        );
      }, 'Provide the original prompt when editing one prompt.'),
    'desktop',
  ),
  'settings.prompt.list': def<PromptProposal[]>()(empty, 'desktop'),
  'settings.prompt.respond': def<null>()(
    z.object({ requestId: z.uuid(), decision: z.enum(['apply', 'reject']) }).strict(),
    'desktop',
  ),
} as const;
