import { z } from 'zod';
import {
  type Automation,
  type AutomationProposal,
  type AutomationRun,
  type AutomationState,
  automationInput,
} from '../domain/automations.ts';
import { def } from './def.ts';
import { empty } from './schemas.ts';

const ref = z.strictObject({ id: z.uuid(), revision: z.number().int().positive() });
export const automationMethods = {
  'automations.list': def<AutomationState>()(empty, 'desktop'),
  'automations.save': def<Automation>()(
    z.strictObject({ input: automationInput, existing: ref.optional() }),
    'desktop',
  ),
  'automations.remove': def<null>()(ref, 'desktop'),
  'automations.preview': def<AutomationRun>()(ref, 'desktop'),
  'automations.proposals': def<AutomationProposal[]>()(empty, 'desktop'),
  /** The user's answer to an agent's draft. Without `input` it is dismissed. */
  'automations.respond': def<Automation | null>()(
    z.strictObject({ id: z.uuid(), input: automationInput.optional() }),
    'desktop',
  ),
  'automations.access': def<null>()(
    z.discriminatedUnion('service', [
      z.strictObject({ service: z.literal('github'), enabled: z.boolean() }),
      z.strictObject({
        service: z.literal('sentry'),
        token: z
          .string()
          .trim()
          .min(1)
          .max(4096)
          .regex(/^[!-~]+$/)
          .nullable(),
      }),
    ]),
    'desktop',
  ),
} as const;
