import type {
  ApprovalMode,
  ChatItem,
  MethodParams,
  NativeAttention,
  PermissionRequest,
  RepoTaskSnapshot,
  SessionLimitOverride,
  SessionSummary,
  SpawnRequest,
} from '@aieditor/shared';
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { attempt, useAction } from '../../api/action.ts';
import { ApiError, PausedError } from '../../api/client.ts';
import {
  createLiveStore,
  createLiveValue,
  liveFamily,
  useLiveList,
  useLiveStore,
  useLiveValue,
} from '../../api/live.ts';
import { useApp } from '../../state/app.tsx';
import { useSettings } from '../settings/data.ts';
import { type LaneSession, laneSessions } from './lanes.ts';
import { autoResumeText } from './list.ts';
import { canRetrySend, noSends, type PromptImage, SendDeadlines, sendReducer } from './logic.ts';

/**
 * Live session data, one shared store each: every session of every repository, a session's transcript,
 * pending permission requests and open hub spawn requests.
 */

export const attentionStores = liveFamily<NativeAttention | null>(
  (api, sessionId) => ({
    initial: null,
    load: () => api.call('native.attention', { sessionId }),
    on: {
      'native.attention': (current, next) => (next.sessionId === sessionId ? next : current),
      'session.removed': (current, event) => (event.sessionId === sessionId ? null : current),
    },
  }),
  true,
);

export function useAttention(sessionId: string): NativeAttention | null {
  const { api } = useApp();
  const store = attentionStores(api, sessionId);
  return useLiveStore(store, store.getSnapshot()).data;
}

const byCreated = (a: SessionSummary, b: SessionSummary) => a.createdAt.localeCompare(b.createdAt);

/** Every session of every repository, oldest first. Callers filter by repository themselves. */
export const sessionStore = createLiveStore({
  method: 'session.list',
  params: {},
  id: (s: SessionSummary) => s.id,
  upsertOn: { 'session.created': true, 'session.updated': true },
  removeOn: { 'session.removed': (e) => e.sessionId },
  sort: byCreated,
  // A removal can be missed while the phone was away: no transcript outlives its session.
  onLoad: (api, list) =>
    transcriptStores.keepOnly(
      api,
      list.map((s) => s.id),
    ),
});

export function useSessions(): {
  list: SessionSummary[];
  loaded: boolean;
  reload: () => Promise<SessionSummary[]>;
} {
  const { list, loaded, reload } = useLiveList(sessionStore);
  return { list, loaded, reload };
}

// A repository can have tasks even when it has no sessions to project them onto.
const repoTasks = createLiveValue({
  method: 'session.listTasks',
  params: {},
  on: { 'session.tasksChanged': (tasks) => tasks },
});
const emptyTasks = { active: [], archived: [] };

export function useRepoTasks() {
  return useLiveValue(repoTasks).value ?? emptyTasks;
}

export function useDeleteArchivedTasks() {
  const { api, toast } = useApp();
  return useAction(async (entries: RepoTaskSnapshot['archived']) => {
    const tasks = entries.map(({ repoId, task }) => ({ repoId, revision: task.revision }));
    await api.call('session.deleteArchivedTasks', { tasks, confirm: true });
    toast(tasks.length === 1 ? 'Archived task deleted' : 'Archived tasks deleted', 'info');
    return true;
  });
}

export function useTaskArchive() {
  const { api, toast } = useApp();
  const [toggle, busy] = useAction(async (repoId: string, revision: number, restore: boolean) => {
    await api.call(restore ? 'session.restoreTask' : 'session.archiveTask', { repoId, revision });
    toast(restore ? 'Task restored' : 'Task archived', 'info');
    return true;
  });
  return {
    busy,
    archive: (repoId: string, revision: number) => toggle(repoId, revision, false),
    restore: (repoId: string, revision: number) => toggle(repoId, revision, true),
  };
}

/** "Resumes at HH:MM" by session id for paused top-level sessions with an armed timer. */
export function useAutoResumeLabels(sessions: SessionSummary[]): ReadonlyMap<string, string> {
  const { settings } = useSettings();
  const enabled = settings?.autoResumeParents ?? true;
  return useMemo(() => {
    const labels = new Map<string, string>();
    if (!enabled) return labels;
    for (const s of sessions) {
      const label = autoResumeText(s);
      if (label) labels.set(s.id, label);
    }
    return labels;
  }, [enabled, sessions]);
}

/** Transcripts kept in memory for chats that are not open. */
export const KEPT_CHATS = 12;

/**
 * Chat items of one session (session.get + session.item), one store per session. A chat that was left is kept for
 * the next visit, in memory only.
 */
export const transcriptStores = createLiveStore({
  method: 'session.get',
  params: (sessionId: string) => ({ sessionId }),
  select: (r) => r.items,
  id: (i: ChatItem) => i.id,
  upsertOn: { 'session.item': (e, sessionId) => (e.sessionId === sessionId ? e.item : null) },
  ofSession: true,
  keep: {
    max: KEPT_CHATS,
    since: (sessionId, since) => ({ sessionId, since }),
    answer: (r) => r,
    adds: { 'session.item': (e) => e.op === 'append' },
    dropOn: { 'session.removed': (e) => e.sessionId },
  },
});

/** What a chat says instead of its transcript: a failed refresh does not take away what is already there. */
export function transcriptError(items: ChatItem[], error: Error | undefined): Error | null {
  if (!error) return null;
  const gone = error instanceof ApiError && error.code === 'not_found';
  return gone || items.length === 0 ? error : null;
}

export function useTranscript(sessionId: string | null): {
  items: ChatItem[];
  error: Error | null;
  loaded: boolean;
} {
  const { list, error, loaded } = useLiveList(transcriptStores, sessionId);
  return { items: list, error: transcriptError(list, error), loaded };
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

export type TaskEdit = Omit<MethodParams<'session.setTask'>, 'sessionId'>;

export function useDismissTaskOffer(sessionId: string) {
  const { api } = useApp();
  return useAction((offerId: string) => api.call('session.dismissTaskOffer', { sessionId, offerId }));
}

export function useSaveTask(sessionId: string) {
  const { api } = useApp();
  return useAction(({ title, revision, criteria, completed, offerId }: TaskEdit) =>
    api.call('session.setTask', { sessionId, title, revision, criteria, completed, offerId }),
  );
}

/**
 * Sending in a chat: the message shows at once as pending and is confirmed by the item the daemon appends
 * to the transcript (which usually arrives before session.prompt answers). It fails on an RPC error, when
 * nothing confirms it within SEND_TIMEOUT_MS, or when the socket drops: the pending item goes away, the
 * text comes back to the composer (`send` resolves false) and the chat shows the failed send with Retry.
 * A phone that only put the app away fails nothing: the transcript says what became of the send on return.
 * Desktop and phone both use this; the state machine itself is `sendReducer` in logic.ts.
 */
export function useSend(sessionId: string) {
  const { api } = useApp();
  const { items } = useTranscript(sessionId);
  const [state, dispatch] = useReducer(sendReducer, noSends);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  // The transcript is the confirmation, folded in while rendering: a pending item is never drawn in the same
  // frame as the real one it became.
  const shown = useMemo(() => sendReducer(state, { type: 'items', items }), [state, items]);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  /** Who waits for the outcome of which send (the composer puts the text back when it resolves false). */
  const waiters = useRef(new Map<string, (ok: boolean) => void>());
  /** Sends that wait for the transcript to be up to date; one that fails meanwhile never goes out. */
  const held = useRef(new Set<string>());

  // biome-ignore lint/correctness/useExhaustiveDependencies: clear another session's sends when it changes
  useEffect(() => dispatch({ type: 'reset' }), [sessionId]);

  // No time to confirm a send while the app was away.
  const deadlines = useMemo(
    () =>
      new SendDeadlines(
        () => !api.paused && api.state === 'open',
        (id) => dispatch({ type: 'failed', id, reason: 'timeout' }),
      ),
    [api],
  );
  useEffect(() => deadlines.sync(shown.pending), [deadlines, shown.pending]);
  useEffect(() => () => deadlines.sync([]), [deadlines]);

  // A dropped socket can neither confirm a send nor answer its RPC. After a pause the transcript still can.
  useEffect(
    () =>
      api.onState(() => {
        if (api.state === 'open') deadlines.restart();
        else if (api.state === 'offline' || api.state === 'unauthorized') {
          held.current.clear();
          dispatch({ type: 'offline' });
        }
      }),
    [api, deadlines],
  );

  // Settle the waiters of sends that are no longer pending: confirmed, or failed.
  useEffect(() => {
    for (const [id, done] of waiters.current) {
      if (shown.pending.some((p) => p.id === id)) continue;
      waiters.current.delete(id);
      done(!shown.failed.some((f) => f.id === id));
    }
  }, [shown]);

  const send = useCallback(
    (text: string, images?: PromptImage[]): Promise<boolean> => {
      const clientSendId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join('');
      const id = `pending:${clientSendId}`;
      const settled = new Promise<boolean>((resolve) => waiters.current.set(id, resolve));
      const message = {
        id,
        clientSendId,
        text,
        ...(api.role ? { source: api.role } : {}),
        at: new Date().toISOString(),
        ...(images?.length ? { images } : {}),
      };
      const prompt = () => {
        if (api.state !== 'open') {
          dispatch({ type: 'failed', id, reason: 'error' });
          return;
        }
        void api
          .call('session.prompt', { sessionId, clientSendId, text, ...(images?.length ? { images } : {}) })
          .catch((e) => {
            // Put away before the answer: it may well have arrived, the transcript or the deadline tells.
            if (!(e instanceof PausedError))
              dispatch({ type: 'failed', id, reason: e instanceof ApiError ? 'error' : 'offline' });
          });
      };
      const store = transcriptStores(api, sessionId);
      const current = store.whenCurrent();
      dispatch({
        type: 'send',
        send: { ...message, ...(current ? { held: true } : {}) },
        items: itemsRef.current,
      });
      if (!current) prompt();
      else {
        // The chat shows kept items and the ones it missed are on their way. One of those can have the same text, and
        // must not pass for this message: it goes out once they are in.
        held.current.add(id);
        void current.then(() => {
          if (!held.current.delete(id)) return;
          const snapshot = store.getSnapshot();
          if (snapshot.error || !snapshot.loaded || api.state !== 'open') {
            dispatch({ type: 'failed', id, reason: 'error' });
            return;
          }
          dispatch({ type: 'release', id, items: snapshot.data });
          prompt();
        });
      }
      return settled;
    },
    [api, sessionId],
  );
  const retry = useCallback(
    (id: string) => {
      const failed = shownRef.current.failed.find((f) => f.id === id);
      if (!failed || !canRetrySend(failed)) return;
      dispatch({ type: 'dismiss', id });
      void send(failed.text, failed.images);
    },
    [send],
  );
  const dismiss = useCallback((id: string) => dispatch({ type: 'dismiss', id }), []);

  return { pending: shown.pending, failed: shown.failed, send, retry, dismiss };
}

/** The same array while no sub-agent changed: the session list is new on every event of every session. */
export function useLanes(sessions: SessionSummary[], id: string): LaneSession[] {
  const next = useMemo(() => laneSessions(sessions, id), [sessions, id]);
  const ref = useRef(next);
  const same =
    ref.current.length === next.length &&
    next.every((l, i) => l.s === ref.current[i]?.s && l.depth === ref.current[i]?.depth);
  if (!same) ref.current = next;
  return ref.current;
}
