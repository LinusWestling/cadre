import { useRef, useState } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { IMAGE_TYPES, pickImages, readImage } from '../../domains/sessions/images.ts';
import type { PromptImage } from '../../domains/sessions/logic.ts';
import { useApp } from '../../state/app.tsx';

/** The images attached to a message that is being written. */
export function useAttachments() {
  const { toast } = useApp();
  const [images, setImages] = useState<PromptImage[]>([]);
  const add = async (files: File[]) => {
    const { take, error } = pickImages(files, images.length);
    if (error) toast(error, 'error');
    try {
      const read = await Promise.all(take.map(readImage));
      setImages((cur) => [...cur, ...read]);
    } catch {
      toast('That image could not be read', 'error');
    }
  };
  const remove = (i: number) => setImages((cur) => cur.filter((_, n) => n !== i));
  return { images, setImages, add, remove };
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
