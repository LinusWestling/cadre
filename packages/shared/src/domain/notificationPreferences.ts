import { z } from 'zod';
import { APP_NAME } from '../app.ts';
import type { PermissionRequest } from './approvals.ts';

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

/** The title is the state. Details belong in the chat. */
export const PHONE_STATUS = {
  permission: 'Permission needed',
  questions: 'Questions',
  working: 'Working',
  completed: 'Completed',
} as const;

export function requestStatus(request: PermissionRequest) {
  return request.kind === 'question' || request.questions || request.limitRaise
    ? PHONE_STATUS.questions
    : PHONE_STATUS.permission;
}

/** Keep the lock screen to project and chat names. Omit slash commands and injected guidance. */
export function notificationContext(repo: string, title = ''): string {
  const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
  const project = clean(repo);
  const chat = clean(title).replace(/^(?:\/\S+(?: |$))+/, '');
  const line =
    !chat || chat === project || chat === 'New session' || chat.startsWith(`[${APP_NAME} guidance]`)
      ? project
      : [project, chat].filter(Boolean).join(' · ');
  const chars = Array.from(line);
  return chars.length > 72 ? `${chars.slice(0, 71).join('').trimEnd()}…` : line;
}
