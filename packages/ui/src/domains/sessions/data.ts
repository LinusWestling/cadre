import type {
  ApprovalMode,
  ChatItem,
  MethodParams,
  NativeAttention,
  PermissionRequest,
  RepoTaskSnapshot,
  SessionLimitOverride,
  SessionSummary,
  SessionTask,
  SpawnRequest,
} from '@aieditor/shared';
import { useMemo, useRef, useSyncExternalStore } from 'react';
import { attempt, useAction } from '../../api/action.ts';
import { ApiError } from '../../api/client.ts';
import { useApiContext } from '../../api/context.ts';
import { latest } from '../../api/latest.ts';
import {
  createLiveStore,
  createLiveValue,
  type LiveApi,
  liveFamily,
  useLiveList,
  useLiveStore,
  useLiveValue,
} from '../../api/live.ts';
import { useApp } from '../../state/app.tsx';
import { useSettings } from '../settings/data.ts';
import { type LaneSession, laneSessions } from './lanes.ts';
import { autoResumeText } from './list.ts';
import { transcriptSends } from './sends.ts';
import { newItem, taskRepo, tasksIn } from './task.ts';
import { TaskEdits } from './taskEdits.ts';
import { type OfferCard, offerCard, offerCards } from './taskOffers.ts';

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
  // A removal can be missed while the connection was down: no transcript outlives its session.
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
export const repoTasks = createLiveValue({
  method: 'session.listTasks',
  params: {},
  on: {
    'session.tasksChanged': (tasks, current) => {
      // Every event includes every repository, so a lower repository version means the snapshot is stale.
      const stale = Object.entries(current?.versions ?? {}).some(
        ([repoId, version]) => version > (tasks.versions?.[repoId] ?? -1),
      );
      return stale && current ? current : tasks;
    },
  },
});

const emptyTasks: RepoTaskSnapshot = { active: [], archived: [] };

export function useTaskSnapshot() {
  return useLiveValue(repoTasks);
}
export function useRepoTasks() {
  return useLiveValue(repoTasks).value ?? emptyTasks;
}

const taskEdits = new WeakMap<LiveApi, TaskEdits>();
export function editsOf(api: LiveApi): TaskEdits {
  let edits = taskEdits.get(api);
  if (!edits) {
    const store = repoTasks(api);
    edits = new TaskEdits(api, { read: () => store.getSnapshot().data, reload: store.reload });
    taskEdits.set(api, edits);
  }
  return edits;
}

/** One repository's list as the user has it, including edits that are still being saved. */
export function useTasks(repoId: string) {
  const { api, toast } = useApp();
  const { active } = useRepoTasks();
  const edits = editsOf(api);
  useSyncExternalStore(edits.subscribe, edits.version);
  const undo = (label: string, run: () => Promise<unknown>) =>
    toast(label, 'info', {
      label: 'Undo',
      run: () => void run().catch(() => toast('Couldn’t undo. Try again.', 'error')),
    });
  return {
    ...tasksIn(
      repoId,
      active.map((e) => (e.repoId === repoId ? { repoId, task: edits.view(e.task) } : e)),
    ),
    edits,
    undo,
    add: (title: string) => api.call('session.saveTask', { repoId, title, criteria: [], completed: false }),
    /** Into Archive, where it can still be restored or deleted. */
    remove: async (task: SessionTask) => {
      const { id: taskId, revision } = await edits.settled(repoId, task);
      await api.call('session.archiveTask', { repoId, taskId, revision });
      undo('Removed', () => api.call('session.restoreTask', { repoId, taskId, revision }));
    },
  };
}

export function useDeleteArchivedTasks() {
  const { api, toast } = useApp();
  return useAction(async (entries: RepoTaskSnapshot['archived']) => {
    const tasks = entries.map(({ repoId, task }) => ({ repoId, taskId: task.id, revision: task.revision }));
    await api.call('session.deleteArchivedTasks', { tasks, confirm: true });
    toast(tasks.length === 1 ? 'Archived task deleted' : 'Archived tasks deleted', 'info');
    return true;
  });
}

export function useRestoreTask() {
  const { api, toast } = useApp();
  return useAction(async (repoId: string, { id: taskId, revision }: SessionTask) => {
    await api.call('session.restoreTask', { repoId, taskId, revision });
    toast('Restored', 'info');
    return true;
  });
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
  keep: {
    max: KEPT_CHATS,
    since: (sessionId, since) => ({ sessionId, since }),
    answer: (r) => r,
    adds: { 'session.item': (e) => e.op === 'append' },
    dropOn: { 'session.removed': (e) => e.sessionId },
  },
});

/**
 * Start following on an explicit click, in parallel with repo.get and before React mounts the chat.
 * The mounted reader takes over this same request. Only the latest selection may move the workspace.
 */
export function chatSwitch(api: LiveApi) {
  const gate = latest();
  let visible = true;
  const read = (id: string) => ({ id, leave: transcriptStores(api, id).subscribe(() => {}) });
  let pending: ReturnType<typeof read> | undefined;
  let pressed: typeof pending;
  let timer: ReturnType<typeof setTimeout>;
  function abandon() {
    clearTimeout(timer);
    pressed?.leave();
    pressed = undefined;
  }
  function release() {
    pending?.leave();
    pending = undefined;
  }
  return {
    show() {
      visible = true;
      return () => {
        visible = false;
        abandon();
        gate.cancel();
        release();
      };
    },
    // Overlap the desktop press with the round trip. A drag or cancelled press
    // must not change the selection, including a repository switch in flight.
    press(id: string) {
      abandon();
      if (!visible || pending?.id === id) return;
      pressed = read(id);
      timer = setTimeout(abandon, 1500);
    },
    abandon,
    begin(id: string | null) {
      const current = gate.begin();
      // A draft may finish while React Activity has disconnected the tab's effects.
      // Keep the selection for its return without holding a hidden transcript reader.
      if (!visible) return current;
      if (id !== pending?.id) {
        release();
        if (id) pending = pressed?.id === id ? pressed : read(id);
      }
      if (pending === pressed) pressed = undefined;
      abandon();
      return current;
    },
    pending: () => !!pending,
    mounted(id: string | null) {
      if (id === pending?.id) release();
    },
    cancel() {
      abandon();
      gate.cancel();
      release();
    },
  };
}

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

/** An agent's suggestion in this chat, with the user's edits. */
export function useTaskOffer(session: SessionSummary) {
  const { api, toast } = useApp();
  const id = session.id;
  const repoId = taskRepo(session);
  const kept = useSyncExternalStore(offerCards.subscribe, () => offerCards.get(id));
  const card = offerCard(session.taskOffer, kept);
  if (!card) return;
  const set = (patch: Partial<OfferCard>) => offerCards.set(id, { ...card, ...patch });
  const settle = (patch: Partial<OfferCard>) => offerCards.patch(id, card.id, patch);
  return {
    card,
    repoId,
    set,
    async add() {
      set({ saving: true, failed: false });
      try {
        const task = await api.call('session.saveTask', {
          repoId,
          title: card.title.trim(),
          criteria: card.items.map(newItem),
          completed: false,
          ...(card.live ? { offer: { sessionId: id, offerId: card.id } } : {}),
        });
        settle({ saving: false, live: false, added: task.id });
        return true;
      } catch {
        settle({ saving: false, failed: true });
        return false;
      }
    },
    async dismiss() {
      set({ saving: true, failed: false });
      try {
        if (card.live) await api.call('session.dismissTaskOffer', { sessionId: id, offerId: card.id });
        settle({ saving: false, live: false, shown: false });
        toast('Dismissed', 'info', { label: 'Undo', run: () => settle({ shown: true }) });
      } catch {
        settle({ saving: false, failed: true });
      }
    },
  };
}

/** An optimistic send belongs to the session, even while no chat or terminal view is open. */
export const sendStore = (api: LiveApi, sessionId: string) =>
  transcriptSends(api, sessionId, transcriptStores(api, sessionId));

export function useSend(sessionId: string) {
  const { api } = useApiContext();
  const store = sendStore(api, sessionId);
  const { pending, failed } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { send, retry, dismiss } = store;
  return { pending, failed, send, retry, dismiss };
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
