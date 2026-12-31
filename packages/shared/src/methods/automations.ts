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
  /** Start a session now. The schedule stays as it is. */
  'automations.run': def<AutomationRun>()(ref, 'desktop'),
  'automations.proposals': def<AutomationProposal[]>()(empty, 'desktop'),
  /** The user's answer to an agent's draft. Without `input` it is dismissed. */
  'automations.respond': def<Automation | null>()(
    z.strictObject({ id: z.uuid(), input: automationInput.optional() }),
    'desktop',
  ),
} as const;
