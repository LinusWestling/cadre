import { fitImages, pickImages } from './images.ts';
import type { PromptImage } from './logic.ts';

/** The pictures of one message that is being written. */
export interface AttachmentDraft {
  images: PromptImage[];
  /** Picks still being read: the message must wait for them. */
  reading: number;
}

const EMPTY: AttachmentDraft = { images: [], reading: 0 };

/**
 * The attached pictures of every message being written, by chat. Kept outside the message box, which goes away
 * while a request takes its place or another page opens; in memory only.
 */
export function attachmentDrafts(read: (f: File) => Promise<PromptImage>) {
  const drafts = new Map<string, AttachmentDraft>();
  const listeners = new Set<() => void>();
  const get = (key: string): AttachmentDraft => drafts.get(key) ?? EMPTY;
  const put = (key: string, d: AttachmentDraft) => {
    if (d.images.length || d.reading) drafts.set(key, d);
    else drafts.delete(key);
    for (const l of listeners) l();
  };
  return {
    get,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    set(key: string, next: (cur: PromptImage[]) => PromptImage[]) {
      const cur = get(key);
      put(key, { ...cur, images: next(cur.images) });
    },
    /** Reads the files into the draft; resolves with what to tell the user, or ''. */
    async add(key: string, files: File[]): Promise<string> {
      const { take, error } = pickImages(files, get(key).images.length);
      if (!take.length) return error;
      put(key, { ...get(key), reading: get(key).reading + 1 });
      const done = await Promise.allSettled(take.map(read));
      const ok = done.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
      // Against what the draft holds now: another pick may have finished meanwhile.
      const cur = get(key);
      const fit = fitImages(cur.images, ok);
      put(key, { images: fit.images, reading: cur.reading - 1 });
      return error || fit.error || (ok.length < done.length ? 'That image could not be read' : '');
    },
  };
}
