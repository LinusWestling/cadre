import { APP_NAME, plainText } from '@aieditor/shared';
import { fitImages } from '../../domains/sessions/images.ts';
import { type PromptImage, restoreDraft } from '../../domains/sessions/logic.ts';

/**
 * Unsent composer text, kept per conversation (a session id, or `new:<repoId>` for the new-session draft) so
 * it survives redraws, switching chats and reloads. Cleared once the message is sent.
 */
export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const PREFIX = 'composer-draft:';
// A hidden composer can lose its watcher before a failed send settles. Keep writes that storage refused.
const unsaved = new Map<string, string>();

function local(): DraftStorage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

export function readDraft(key: string | undefined, s: DraftStorage | null = local()): string {
  if (!key) return '';
  const pending = unsaved.get(key);
  if (pending !== undefined) return plainText(pending);
  try {
    return plainText(s?.getItem(PREFIX + key) ?? '');
  } catch {
    return '';
  }
}

export function writeDraft(key: string | undefined, text: string, s: DraftStorage | null = local()): void {
  if (!key) return;
  if (s) {
    try {
      if (text) s.setItem(PREFIX + key, text);
      else s.removeItem(PREFIX + key);
      unsaved.delete(key);
      return;
    } catch {}
  }
  // An empty value must also mask a stale draft when storage or removeItem is unavailable.
  unsaved.set(key, text);
}

const textWatchers = new Set<() => void>();

/** The text in a composer changed (typed, sent, recovered). */
export function draftTextChanged(): void {
  for (const f of textWatchers) f();
}

/** Be told when a draft's text or images change. */
export function watchDrafts(f: () => void): () => void {
  textWatchers.add(f);
  const offImages = watchDraftImages(f);
  return () => {
    textWatchers.delete(f);
    offImages();
  };
}

const openDrafts = new Map<string, { read: () => string; show: (text: string) => void }>();

/** A mounted composer may have newer text than its last write to storage. */
export function watchDraftRecovery(key: string, read: () => string, show: (text: string) => void) {
  const reader = { read, show };
  openDrafts.set(key, reader);
  return () => {
    if (openDrafts.get(key) === reader) openDrafts.delete(key);
  };
}

/** What the composer shows now, or what is kept for it while it is not on screen. */
export function currentDraft(key: string, s: DraftStorage | null = local()): string {
  return openDrafts.get(key)?.read() ?? readDraft(key, s);
}

/** Put another text in the composer, on screen or kept. */
export function replaceDraft(key: string, text: string, s: DraftStorage | null = local()): void {
  writeDraft(key, text, s);
  openDrafts.get(key)?.show(text);
}

/** Restore a failed message. Returns the text if no visible composer received it. */
export function recoverDraft(
  key: string,
  failed: string,
  s: DraftStorage | null = local(),
): string | undefined {
  const open = openDrafts.get(key);
  const next = restoreDraft(open?.read() ?? readDraft(key, s), failed);
  writeDraft(key, next, s);
  if (!open) return next;
  open.show(next);
}

/**
 * Unsent images, by the same key as the text. Kept in memory only (they are too big for localStorage): they
 * survive another chat, another screen and a redraw, not a restart of the app.
 */
const images = new Map<string, PromptImage[]>();
const NO_IMAGES: PromptImage[] = [];
const watchers = new Set<() => void>();

// A draft may move to another project or lose its composer while a file is being decoded.
const reads = new Map<string, { key: string; count: number }>();
const errors = new Map<string, string>();
export const preparingImages = (key?: string) => (key && reads.get(key)?.count) || 0;
export const imageError = (key: string) => errors.get(key) ?? '';
export function setImageError(key: string, error: string) {
  if (error) errors.set(key, error);
  else errors.delete(key);
  for (const f of watchers) f();
}

export async function prepareImages(
  key: string,
  pending: Promise<PromptImage>[],
  error = '',
  names: string[] = [],
) {
  const batch = reads.get(key) ?? { key, count: 0 };
  batch.count += pending.length;
  reads.set(key, batch);
  setImageError(key, error);
  try {
    const results = await Promise.allSettled(pending);
    const target = batch.key;
    if (reads.get(target) !== batch) return;
    const ready = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    const fit = fitImages(readDraftImages(target), ready);
    writeDraftImages(target, fit.images);
    const failed = results.flatMap((r, i) => (r.status === 'rejected' ? [names[i] || 'An image'] : []));
    if (failed.length || fit.error)
      setImageError(
        target,
        [fit.error, failed.length ? `${failed.join(', ')} could not be read` : ''].filter(Boolean).join('. '),
      );
  } finally {
    batch.count -= pending.length;
    if (!batch.count && reads.get(batch.key) === batch) reads.delete(batch.key);
    for (const f of watchers) f();
  }
}

/** Be told when a draft's images change (a composer shows what is stored, whoever stored it). */
export function watchDraftImages(f: () => void): () => void {
  watchers.add(f);
  return () => watchers.delete(f);
}

export function readDraftImages(key: string | undefined): PromptImage[] {
  return (key && images.get(key)) || NO_IMAGES;
}

export function writeDraftImages(key: string | undefined, list: PromptImage[]): void {
  if (!key) return;
  if (list.length) images.set(key, list);
  else images.delete(key);
  for (const f of watchers) f();
}

/**
 * The composer's key changed under it (the new-session draft moved to another project). A draft waiting under
 * the new key, text or images, is shown and the old one stays whole under its own key; with none there, the
 * old one moves along (`moved`). `text` is what the composer holds now, its images are stored already.
 */
export function switchDraft(
  from: string | undefined,
  to: string | undefined,
  text: string,
  s: DraftStorage | null = local(),
): { text: string; images: PromptImage[]; moved: boolean } {
  const own = readDraft(to, s);
  const ownImages = readDraftImages(to);
  if (own || ownImages.length || preparingImages(to)) {
    writeDraft(from, text, s);
    return { text: own, images: ownImages, moved: false };
  }
  const moving = readDraftImages(from);
  if (from && to) {
    const pending = reads.get(from);
    if (pending) {
      reads.delete(from);
      pending.key = to;
      reads.set(to, pending);
    }
    const error = errors.get(from);
    errors.delete(from);
    if (error) errors.set(to, error);
    else errors.delete(to);
  }
  writeDraft(from, '', s);
  writeDraftImages(from, []);
  writeDraft(to, text, s);
  writeDraftImages(to, moving);
  return { text, images: moving, moved: true };
}

/**
 * A kept draft went out: clear it, unless a newer draft was saved under the same key since (a composer that
 * replaced the one that sent it). Returns whether it cleared.
 */
export function clearSentDraft(key: string, sent: string, s: DraftStorage | null = local()): boolean {
  if (readDraft(key, s) !== sent) return false;
  writeDraft(key, '', s);
  return true;
}

/** Forget what is unsent under a key (its session was deleted). */
export function clearDraft(key: string, s: DraftStorage | null = local()): void {
  reads.delete(key);
  errors.delete(key);
  writeDraft(key, '', s);
  writeDraftImages(key, []);
}

const DRAFT_REPO = 'new-session-repo';
export const newDraftKey = (repoId: string | undefined): string => `new:${repoId ?? ''}`;

// The onboarding draft belongs to the composer across project picks, including projects with their own draft.
const FIRST_QUESTION_KEY = 'onboarding:first-question';

export function firstQuestionDraftKey(s: DraftStorage | null = local()): string | undefined {
  return readDraft(FIRST_QUESTION_KEY, s) ||
    readDraftImages(FIRST_QUESTION_KEY).length ||
    preparingImages(FIRST_QUESTION_KEY)
    ? FIRST_QUESTION_KEY
    : undefined;
}

export function prepareFirstQuestion(repoId: string | undefined, s: DraftStorage | null = local()): void {
  const key = newDraftKey(repoId);
  if (readDraft(key, s) || readDraftImages(key).length || preparingImages(key) || firstQuestionDraftKey(s))
    return;
  writeDraft(
    FIRST_QUESTION_KEY,
    `What tools and functionality does ${APP_NAME} have that's good for me to know?`,
    s,
  );
}

/** Setup drafts use their own composer even when a normal draft uses the same repository. */
export function prepareIntegrationDraft(
  service: string | undefined,
  prompt: string,
  s: DraftStorage | null = local(),
): string {
  const key = `integration:${service ?? ''}`;
  if (!readDraft(key, s) && !readDraftImages(key).length) writeDraft(key, prompt, s);
  return key;
}

/** The project picked for the new-session draft, so an unsent one comes back where it was. */
export function rememberDraftRepo(repoId: string | null, s: DraftStorage | null = local()): void {
  try {
    if (repoId) s?.setItem(DRAFT_REPO, repoId);
    else s?.removeItem(DRAFT_REPO);
  } catch {}
}

/** That project, while something unsent waits there; without it a new session starts with no project picked. */
export function unsentDraftRepo(s: DraftStorage | null = local()): string | null {
  let id: string | null = null;
  try {
    id = s?.getItem(DRAFT_REPO) ?? null;
  } catch {}
  if (!id) return null;
  const key = newDraftKey(id);
  return readDraft(key, s) || readDraftImages(key).length || preparingImages(key) || firstQuestionDraftKey(s)
    ? id
    : null;
}

/** How long typing pauses before the text is written (every keystroke would write storage). */
export const DRAFT_SAVE_MS = 300;
