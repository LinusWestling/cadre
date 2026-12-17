import { fitImages } from '../../domains/sessions/images.ts';
import type { PromptImage } from '../../domains/sessions/logic.ts';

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

function local(): DraftStorage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

export function readDraft(key: string | undefined, s: DraftStorage | null = local()): string {
  if (!key || !s) return '';
  try {
    return s.getItem(PREFIX + key) ?? '';
  } catch {
    return '';
  }
}

export function writeDraft(key: string | undefined, text: string, s: DraftStorage | null = local()): void {
  if (!key || !s) return;
  try {
    if (text) s.setItem(PREFIX + key, text);
    else s.removeItem(PREFIX + key);
  } catch {}
}

/**
 * The composer's key changed under it (the new-session draft moved to another repository). The new key's
 * own draft wins and the old text stays under the old key; with none there, the text moves along.
 * Returns the text to show.
 */
export function switchDraft(
  from: string | undefined,
  to: string | undefined,
  text: string,
  s: DraftStorage | null = local(),
): string {
  const own = readDraft(to, s);
  if (own) {
    writeDraft(from, text, s);
    return own;
  }
  writeDraft(from, '', s);
  writeDraft(to, text, s);
  return text;
}

/**
 * Unsent images, by the same key as the text. Kept in memory only (they are too big for localStorage): they
 * survive another chat, another screen and a redraw, not a restart of the app.
 */
const images = new Map<string, PromptImage[]>();

export function readDraftImages(key: string | undefined): PromptImage[] {
  return (key && images.get(key)) || [];
}

export function writeDraftImages(key: string | undefined, list: PromptImage[]): void {
  if (!key) return;
  if (list.length) images.set(key, list);
  else images.delete(key);
}

/**
 * The images that go with `switchDraft`; call it first. They stay with their text: when the new key has a text
 * of its own they wait under the old key, else they move along. Returns the images to show.
 */
export function switchDraftImages(
  from: string | undefined,
  to: string | undefined,
  s: DraftStorage | null = local(),
): PromptImage[] {
  const there = readDraftImages(to);
  if (readDraft(to, s)) return there;
  const moved = fitImages(there, readDraftImages(from)).images;
  writeDraftImages(from, []);
  writeDraftImages(to, moved);
  return moved;
}

const DRAFT_REPO = 'new-session-repo';
export const newDraftKey = (repoId: string | undefined): string => `new:${repoId ?? ''}`;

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
  return readDraft(key, s) || readDraftImages(key).length ? id : null;
}

/** How long typing pauses before the text is written (every keystroke would write storage). */
export const DRAFT_SAVE_MS = 300;
