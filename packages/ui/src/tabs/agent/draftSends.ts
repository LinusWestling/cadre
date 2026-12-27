import { useCallback, useSyncExternalStore } from 'react';
import type { useSend } from '../../domains/sessions/data.ts';
import {
  canRetrySend,
  type FailedDraft,
  type FailedSend,
  failedDraft,
  type PromptImage,
  withoutFailed,
} from '../../domains/sessions/logic.ts';
import {
  currentDraft,
  readDraftImages,
  recoverDraft,
  replaceDraft,
  watchDrafts,
  writeDraftImages,
} from './composerDraft.ts';

type Sends = Pick<ReturnType<typeof useSend>, 'failed' | 'send' | 'retry' | 'dismiss'>;

/**
 * Retry of a message whose text went back to the composer: the copy leaves the box so it is not sent twice, and
 * comes back when the retry fails too.
 */
export async function retryFromDraft(
  key: string,
  failed: FailedSend,
  retry: (id: string) => Promise<boolean>,
): Promise<void> {
  const images = failed.images ?? [];
  const text = currentDraft(key);
  if (failedDraft(failed, text, readDraftImages(key)) === 'back') {
    replaceDraft(key, withoutFailed(text, failed.text));
    writeDraftImages(
      key,
      readDraftImages(key).filter((image) => !images.includes(image)),
    );
  }
  if (await retry(failed.id)) return;
  recoverDraft(key, failed.text);
  const now = readDraftImages(key);
  writeDraftImages(key, [...images.filter((image) => !now.includes(image)), ...now]);
}

// Failed messages whose text was cleared from the box. What is typed there afterwards is another message.
const cleared = new Set<string>();

/** What the box holds of a failed message, following it from change to change. */
export function followDraft(key: string, failed: FailedSend): FailedDraft {
  const now = failedDraft(failed, currentDraft(key), readDraftImages(key));
  if (now === 'back') cleared.delete(failed.id);
  if (now === 'empty') cleared.add(failed.id);
  return cleared.has(failed.id) ? 'empty' : now;
}

/** The failed messages that sending the box replaces: those whose text is in it, as it was or edited. */
export const replacedBySend = (failed: readonly FailedSend[], states: readonly FailedDraft[]): FailedSend[] =>
  failed.filter((f, i) => canRetrySend(f) && (states[i] === 'back' || states[i] === 'edited'));

/** The failed messages of a chat together with what its composer holds of them. */
export function useDraftSends(key: string, sends: Sends) {
  const { failed, send, retry, dismiss } = sends;
  // A string, so typing redraws the chat only when a row has something else to say.
  const states = useSyncExternalStore(watchDrafts, () => failed.map((f) => followDraft(key, f)).join()).split(
    ',',
  ) as FailedDraft[];
  return {
    draftOf: (id: string): FailedDraft => states[failed.findIndex((f) => f.id === id)] ?? 'empty',
    retry: useCallback(
      (id: string, onStart?: (clientSendId: string) => void) => {
        const f = failed.find((x) => x.id === id);
        if (f) void retryFromDraft(key, f, (id) => retry(id, onStart));
      },
      [key, failed, retry],
    ),
    // `states` is from before the box was emptied for this send.
    send: (text: string, images?: PromptImage[], onStart?: (clientSendId: string) => void) => {
      for (const f of replacedBySend(failed, states)) dismiss(f.id);
      return send(text, images, onStart);
    },
  };
}
