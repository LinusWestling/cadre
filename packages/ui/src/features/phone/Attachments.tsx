import { useRef, useSyncExternalStore } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { attachmentDrafts } from '../../domains/sessions/attachments.ts';
import { IMAGE_TYPES, readImage } from '../../domains/sessions/images.ts';
import type { PromptImage } from '../../domains/sessions/logic.ts';
import { useApp } from '../../state/app.tsx';

const drafts = attachmentDrafts(readImage);

/** Puts pictures into a chat's message box from outside (a first message that did not go out). */
export const keepAttachments = (key: string, images: PromptImage[]) => drafts.set(key, () => images);

/** The images attached to the message being written in `key` (a session, or the new one). */
export function useAttachments(key: string) {
  const { toast } = useApp();
  const { images, reading } = useSyncExternalStore(drafts.subscribe, () => drafts.get(key));
  const add = async (files: File[]) => {
    const error = await drafts.add(key, files);
    if (error) toast(error, 'error');
  };
  const setImages = (next: (cur: PromptImage[]) => PromptImage[]) => drafts.set(key, next);
  const remove = (i: number) => setImages((cur) => cur.filter((_, n) => n !== i));
  return { images, reading: reading > 0, setImages, add, remove };
}

type Attachments = ReturnType<typeof useAttachments>;

/** Opens the phone's photo picker (or camera). */
export function AttachButton({ att, disabled }: { att: Attachments; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        className="pround quiet"
        aria-label="Attach a picture"
        disabled={disabled}
        onClick={() => input.current?.click()}
        data-testid="ph-attach"
      >
        <Icon name="clip" size="l" />
      </button>
      <input
        ref={input}
        type="file"
        accept={IMAGE_TYPES.join(',')}
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.currentTarget.files ?? [])];
          // The same picture can be picked again after it was removed.
          e.currentTarget.value = '';
          void att.add(files);
        }}
      />
    </>
  );
}

export function AttachedImages({ att }: { att: Attachments }) {
  if (!att.images.length) return null;
  return (
    <div className="patts" data-testid="ph-attached">
      {att.images.map((im, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: attachments have no id
        <span key={i}>
          <img src={`data:${im.mimeType};base64,${im.data}`} alt={`Attachment ${i + 1}`} />
          <button type="button" aria-label={`Remove attachment ${i + 1}`} onClick={() => att.remove(i)}>
            <Icon name="x" size="s" />
          </button>
        </span>
      ))}
    </div>
  );
}
