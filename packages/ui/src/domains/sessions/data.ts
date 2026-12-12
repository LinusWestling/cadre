import type {
  ApprovalMode,
  ChatItem,
  MethodParams,
  PermissionRequest,
  SessionLimitOverride,
  SessionSummary,
  SpawnRequest,
} from '@aieditor/shared';
import { useMemo } from 'react';
import { attempt } from '../../api/action.ts';
import { createLiveStore, useLiveList } from '../../api/live.ts';
import { useApp } from '../../state/app.tsx';

/**
 * Live session data, one shared store each: every session of every repository, a session's transcript,
 * pending permission requests and open hub spawn requests.
 */

const byCreated = (a: SessionSummary, b: SessionSummary) => a.createdAt.localeCompare(b.createdAt);

/** Every session of every repository, oldest first. Callers filter by repository themselves. */
export const sessionStore = createLiveStore({
  method: 'session.list',
  params: {},
  id: (s: SessionSummary) => s.id,
  upsertOn: { 'session.created': true, 'session.updated': true },
  removeOn: { 'session.removed': (e) => e.sessionId },
  sort: byCreated,
});

export function useSessions(): {
  list: SessionSummary[];
  loaded: boolean;
  reload: () => Promise<SessionSummary[]>;
} {
  const { list, loaded, reload } = useLiveList(sessionStore);
  return { list, loaded, reload };
}

/** Chat items of one session (session.get + session.item), one store per open session. */
export const transcriptStores = createLiveStore({
  method: 'session.get',
  params: (sessionId: string) => ({ sessionId }),
  select: (r) => r.items,
  id: (i: ChatItem) => i.id,
  upsertOn: { 'session.item': (e, sessionId) => (e.sessionId === sessionId ? e.item : null) },
});

export function useTranscript(sessionId: string | null): {
  items: ChatItem[];
  error: Error | null;
  loaded: boolean;
} {
  const { list, error, loaded } = useLiveList(transcriptStores, sessionId);
  return { items: list, error: error ?? null, loaded };
}

export const permissionStore = createLiveStore({
  method: 'permission.list',
  params: {},
  id: (p: PermissionRequest) => p.id,
  upsertOn: { 'permission.requested': true },
  removeOn: { 'permission.resolved': (r) => r.requestId },
});

/** Pending permission requests, of every session or only of the given session id(s). */
export function usePermissions(sessions?: string | ReadonlySet<string>): PermissionRequest[] {
  const { list } = useLiveList(permissionStore);
  return useMemo(() => {
    if (sessions === undefined) return list;
    return typeof sessions === 'string'
      ? list.filter((p) => p.sessionId === sessions)
      : list.filter((p) => sessions.has(p.sessionId));
  }, [list, sessions]);
}

const limitOverrideStores = createLiveStore({
  method: 'hub.limitOverride.list',
  params: (sessionId: string) => ({ sessionId }),
  id: (override: SessionLimitOverride) => override.limit,
  upsertOn: { 'hub.limitOverride.updated': (e, sessionId) => (e.sessionId === sessionId ? e : null) },
  removeOn: { 'hub.limitOverride.removed': (e, sessionId) => (e.sessionId === sessionId ? e.limit : null) },
});

export function useSessionLimitOverrides(sessionId: string): SessionLimitOverride[] {
  return useLiveList(limitOverrideStores, sessionId).list;
}

export const spawnStore = createLiveStore({
  method: 'hub.spawn.list',
  params: {},
  id: (r: SpawnRequest) => r.id,
  upsertOn: { 'hub.spawnRequested': true },
  removeOn: { 'hub.spawnResolved': (r) => r.requestId },
});

/** Open spawn approval requests (ag-spawn), of every session or of one parent. */
export function useSpawnRequests(parentSessionId?: string): SpawnRequest[] {
  const { list } = useLiveList(spawnStore);
  return useMemo(
    () => (parentSessionId ? list.filter((r) => r.parentSessionId === parentSessionId) : list),
    [list, parentSessionId],
  );
}

type PromptImages = MethodParams<'session.prompt'>['images'];

/**
 * What a chat does to its session. Each action shows a failure as an error toast and resolves to whether it
 * worked (or to the daemon's answer, undefined on failure); none throws.
 */
export function useSessionActions(sessionId: string) {
  const { api, toast } = useApp();
  return useMemo(() => {
    const ok = async (fn: () => Promise<unknown>) => (await attempt(fn, toast)).ok;
    const value = async <R>(fn: () => Promise<R>) => {
      const r = await attempt(fn, toast);
      return r.ok ? r.value : undefined;
    };
    return {
      prompt: (text: string, images?: PromptImages) =>
        ok(() => api.call('session.prompt', { sessionId, text, ...(images ? { images } : {}) })),
      cancel: () => ok(() => api.call('session.cancel', { sessionId })),
      retry: () => value(() => api.call('session.retry', { sessionId })),
      /** Switching to yolo needs `confirmYolo` (the daemon refuses it otherwise). */
      setMode: (mode: ApprovalMode, opts: { confirmYolo?: boolean; force?: boolean } = {}) =>
        ok(() =>
          api.call('session.setMode', {
            sessionId,
            mode,
            ...(opts.confirmYolo ? { confirmYolo: true } : {}),
            ...(opts.force ? { force: true } : {}),
          }),
        ),
      setModel: (model: string, force = false) =>
        ok(() => api.call('session.setModel', { sessionId, model, ...(force ? { force } : {}) })),
      setEffort: (effort: string, force = false) =>
        ok(() => api.call('session.setEffort', { sessionId, effort, ...(force ? { force } : {}) })),
      revertEdit: (toolCallId: string) =>
        value(() => api.call('session.revertEdit', { sessionId, toolCallId })),
      /** A message that was never delivered: send it now or drop it. */
      unsent: (itemId: string, action: 'send' | 'discard') =>
        ok(() => api.call('session.unsent', { sessionId, itemId, action })),
      /** Answer a permission request (of this session or one of its children). */
      respond: (requestId: string, optionId: string, note = false) =>
        ok(() => api.call('permission.respond', { requestId, optionId, ...(note ? { note } : {}) })),
    };
  }, [api, toast, sessionId]);
}

export type SessionActions = ReturnType<typeof useSessionActions>;
