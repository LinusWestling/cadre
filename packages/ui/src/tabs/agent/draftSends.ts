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

/** The failed messages of a chat together with what its composer holds of them. */
export function useDraftSends(key: string, sends: Sends) {
  const { failed, send, retry, dismiss } = sends;
  // A string, so typing redraws the chat only when a row has something else to say.
  const states = useSyncExternalStore(watchDrafts, () =>
    failed.map((f) => failedDraft(f, currentDraft(key), readDraftImages(key))).join(),
  ).split(',') as FailedDraft[];
  return {
    draftOf: (id: string): FailedDraft => states[failed.findIndex((f) => f.id === id)] ?? 'empty',
    retry: useCallback(
      (id: string) => {
        const f = failed.find((x) => x.id === id);
        if (f) void retryFromDraft(key, f, retry);
      },
      [key, failed, retry],
    ),
    /** Sending from the box takes the failed messages along: their text was in it, as it was or edited. */
    send: (text: string, images?: PromptImage[]) => {
      for (const f of failed) if (canRetrySend(f)) dismiss(f.id);
      return send(text, images);
    },
  };
}
