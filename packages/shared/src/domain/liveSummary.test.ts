import { describe, expect, it } from 'vitest';
import type { SessionSummary } from './agents.ts';
import { liveSummary } from './liveSummary.ts';
import type { NotificationPreferences } from './notificationPreferences.ts';

describe('liveSummary', () => {
  it.each(['waiting', 'login-needed', 'paused'] as const)(
    'does not call a chat finished while it is %s with those alerts off',
    (state) => {
      const at = new Date().toISOString();
      const root = { id: 'root', repoId: 'r', state, createdAt: at, updatedAt: at } as SessionSummary;
      const child = {
        ...root,
        id: 'child',
        parentId: 'root',
        state: 'done',
        inactiveAt: at,
      } as SessionSummary;
      const prefs = {
        standard: { approval: false, usageLimit: false, finished: true },
        visual: { liveProgress: true, runningOnLockScreen: true, followedSessions: [] },
      } as unknown as NotificationPreferences;
      expect(liveSummary([root, child], new Set(), prefs, Date.now())).toBeNull();
      expect(
        liveSummary([{ ...root, state: 'done', inactiveAt: at }, child], new Set(), prefs, Date.now()),
      ).toMatchObject({ kind: 'finished', summary: { done: 1 } });
    },
  );
});
