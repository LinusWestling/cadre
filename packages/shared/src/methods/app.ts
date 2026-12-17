/** App info and event subscription. */
import { z } from 'zod';
import type { AppInfo } from '../domain/system.ts';
import { def } from './def.ts';
import { empty } from './schemas.ts';

export const appMethods = {
  'app.info': def<AppInfo>()(empty, 'device'),
  /** `sessions`: send `session.item` and `toolcall.updated` of these sessions only. Absent: of every session. */
  'events.subscribe': def<{ topics: string[] }>()(
    z
      .object({ topics: z.array(z.string()).max(64), sessions: z.array(z.string()).max(64).optional() })
      .strict(),
    'device',
  ),
} as const;
