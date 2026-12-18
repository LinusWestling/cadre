/** App settings. */
import { z } from 'zod';
import type { PromptProposal } from '../assistantPrompts.ts';
import type { Settings } from '../domain/system.ts';
import { def } from './def.ts';
import { empty } from './schemas.ts';

export const settingsMethods = {
  'settings.get': def<Settings>()(empty, 'device'),
  'settings.set': def<Settings>()(z.object({ patch: z.record(z.string(), z.unknown()) }).strict(), 'desktop'),
  'settings.prompt.list': def<PromptProposal[]>()(empty, 'desktop'),
  'settings.prompt.respond': def<null>()(
    z.object({ requestId: z.uuid(), decision: z.enum(['apply', 'reject']) }).strict(),
    'desktop',
  ),
} as const;
