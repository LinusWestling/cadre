import { z } from 'zod';

export const notificationPreferencesSchema = z
  .object({
    standard: z
      .object({
        approval: z.boolean().default(true),
        approvalOnLockScreen: z.boolean().default(true),
        finished: z.boolean().default(true),
        usageLimit: z.boolean().default(true),
      })
      .strict()
      .prefault({}),
    visual: z
      .object({
        liveProgress: z.boolean().default(false),
        runningOnLockScreen: z.boolean().default(false),
        followedSessions: z.array(z.string().min(1).max(128)).max(1000).default([]),
      })
      .strict()
      .prefault({}),
  })
  .strict();

export type NotificationPreferences = z.infer<typeof notificationPreferencesSchema>;
