import type { ChatItem } from '@aieditor/shared';
import { type ApiClient, ApiError, PausedError } from '../../api/client.ts';
import type { LiveApi, LiveStore } from '../../api/live.ts';
import {
  canRetrySend,
  noSends,
  type PromptImage,
  type SendAction,
  SendDeadlines,
  sendReducer,
} from './logic.ts';

type SendApi = LiveApi & Partial<Pick<ApiClient, 'paused' | 'role' | 'requestParts'>>;
const stores = new WeakMap<LiveStore<ChatItem[]>, ReturnType<typeof createSendStore>>();

/** Chat and terminal presentations share sends for as long as their transcript store lives. */
export function transcriptSends(api: SendApi, sessionId: string, transcript: LiveStore<ChatItem[]>) {
  let store = stores.get(transcript);
  if (!store) {
    store = createSendStore(api, sessionId, transcript);
    stores.set(transcript, store);
  }
  return store;
}

function createSendStore(api: SendApi, sessionId: string, transcript: LiveStore<ChatItem[]>) {
  let state = noSends;
  const listeners = new Set<() => void>();
  const waiters = new Map<string, (ok: boolean) => void>();
  let stop: (() => void) | undefined;
  const deadlines = new SendDeadlines(
    () => !api.paused && api.state === 'open',
    (id) => dispatch({ type: 'failed', id, reason: 'timeout' }),
  );

  function stopIfIdle() {
    if (listeners.size || state.pending.length) return;
    stop?.();
    stop = undefined;
  }

  function updateTranscript() {
    if (state.pending.length || state.failed.length)
      dispatch({ type: 'items', items: transcript.getSnapshot().data });
  }

  function dispatch(action: SendAction) {
    const next = sendReducer(state, action);
    if (next === state) return;
    state = next;
    deadlines.sync(state.pending);
    for (const [id, done] of waiters) {
      if (state.pending.some((p) => p.id === id)) continue;
      waiters.delete(id);
      done(!state.failed.some((f) => f.id === id));
    }
    for (const listener of listeners) listener();
    stopIfIdle();
  }

  function start() {
    if (stop) return;
    const offTranscript = transcript.subscribe(updateTranscript);
    const offState = api.onState(() => {
      if (api.state === 'open') deadlines.restart();
      else if (api.state === 'offline' || api.state === 'unauthorized') dispatch({ type: 'offline' });
    });
    stop = () => {
      offState();
      offTranscript();
    };
  }

  function send(
    text: string,
    images?: PromptImage[],
    onStart?: (clientSendId: string) => void,
  ): Promise<boolean> {
    // The phone restores the original attachment objects. Only an explicit resubmission
    // of that unchanged draft on a deduplicating daemon may reuse the send id.
    const retry =
      api.requestParts && images?.length
        ? state.failed.find(
            (f) =>
              !canRetrySend(f) &&
              f.text === text &&
              f.images?.length === images.length &&
              images.every((im, i) => im === f.images?.[i]),
          )
        : undefined;
    if (retry) dispatch({ type: 'dismiss', id: retry.id });
    // Dismiss can release the last reader. Keep listening even through a chat switch.
    start();
    const attemptId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    const clientSendId = retry?.clientSendId ?? attemptId;
    // The local view can track this send even if its pending item never reaches the screen.
    onStart?.(clientSendId);
    const id = `pending:${attemptId}`;
    const settled = new Promise<boolean>((resolve) => waiters.set(id, resolve));
    const current = transcript.whenCurrent();
    const pictureParams = images?.length ? { images } : {};
    dispatch({
      type: 'send',
      send: {
        id,
        clientSendId,
        text,
        ...(api.role ? { source: api.role } : {}),
        at: new Date().toISOString(),
        ...pictureParams,
        ...(current ? { held: true } : {}),
        ...(retry ? { resubmitted: true } : {}),
      },
      items: transcript.getSnapshot().data,
    });

    const fail = (reason: 'error' | 'offline') => dispatch({ type: 'failed', id, reason });
    const prompt = () => {
      if (api.state !== 'open') return fail('error');
      void api.call('session.prompt', { sessionId, clientSendId, text, ...pictureParams }).catch((e) => {
        // A phone put away before the answer can still confirm the message on return.
        if (!(e instanceof PausedError)) fail(e instanceof ApiError ? 'error' : 'offline');
      });
    };
    if (!current) prompt();
    else {
      void current.then(() => {
        if (!state.pending.some((p) => p.id === id)) return;
        const snapshot = transcript.getSnapshot();
        if (snapshot.error || !snapshot.loaded || api.state !== 'open') return fail('error');
        dispatch({ type: 'release', id, items: snapshot.data });
        if (state.pending.some((p) => p.id === id)) prompt();
      });
    }
    return settled;
  }

  const dismiss = (id: string) => dispatch({ type: 'dismiss', id });

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      start();
      updateTranscript();
      return () => {
        listeners.delete(listener);
        stopIfIdle();
      };
    },
    getSnapshot: () => state,
    send,
    /** Sends a failed message again. Resolves like `send`; true when there is nothing to retry. */
    retry(id: string, onStart?: (clientSendId: string) => void): Promise<boolean> {
      const failed = state.failed.find((f) => f.id === id);
      if (!failed || !canRetrySend(failed)) return Promise.resolve(true);
      dismiss(id);
      return send(failed.text, failed.images, onStart);
    },
    dismiss,
  };
}
