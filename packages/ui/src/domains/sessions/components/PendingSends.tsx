import { Fragment } from 'react';
import { Icon } from '../../../design/Icon.tsx';
import {
  canRetrySend,
  type FailedDraft,
  type FailedSend,
  type PendingSend,
  type PromptImage,
} from '../logic.ts';
import { UserMessageText } from './UserMessageText.tsx';

/** Retry sends the message as it was, so it is not offered once its copy in the box was edited. */
const NOT_SENT: Record<FailedDraft, string> = {
  back: 'Message not sent. Your text is back in the box.',
  edited: 'Message not sent. Your edited text is in the box.',
  empty: 'Message not sent. Try again.',
};

/** The images of a message still on its way: the bytes are here, so there is no signed URL to fetch yet. */
function LocalImages({ images }: { images: PromptImage[] }) {
  return (
    <div className="ag-imgs">
      {images.map((im, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: attachments have no id
        <span key={i} className="ag-img">
          <img src={`data:${im.mimeType};base64,${im.data}`} alt="attachment" />
        </span>
      ))}
    </div>
  );
}

/**
 * The messages of this chat that are not in the transcript yet: `pending` ones (sent, shown at once, replaced
 * by the real item once the daemon has it) and the sends that failed, with Retry. Desktop and phone render
 * this; `phone` only swaps the classes (the phone's bubbles align themselves as direct children).
 */
export function PendingSends({
  pending,
  failed,
  onRetry,
  onDismiss,
  draftOf,
  knownSkills,
  phone = false,
  measuredLift = false,
}: {
  pending: PendingSend[];
  failed: FailedSend[];
  /** Send the failed message again. */
  onRetry: (id: string) => void;
  /** Hide the error (its text is in the composer). */
  onDismiss: (id: string) => void;
  /** What the composer holds of a failed message. Without it the row does not say where the text is. */
  draftOf?: ((id: string) => FailedDraft) | undefined;
  knownSkills?: ReadonlySet<string> | undefined;
  phone?: boolean;
  measuredLift?: boolean;
}) {
  if (!pending.length && !failed.length) return null;
  const bubble = phone ? 'msg me pending' : 'ag-bubble me';
  const status = phone ? 'pdeliv' : 'ag-deliv';
  const id = phone ? 'ph' : 'msg';
  return (
    <>
      {pending.map((p) => {
        const body = (
          <>
            {p.images?.length ? <LocalImages images={p.images} /> : null}
            <div
              className={measuredLift ? bubble : `${bubble} send-lift`}
              data-client-send-id={measuredLift ? p.clientSendId : undefined}
              data-testid={`${id}-sending`}
            >
              <UserMessageText text={p.text} knownSkills={knownSkills} />
            </div>
            <span className={status} role="status">
              Sending…
            </span>
          </>
        );
        return phone ? (
          <Fragment key={p.id}>{body}</Fragment>
        ) : (
          <div key={p.id} className="ag-user queued">
            {body}
          </div>
        );
      })}
      {failed.map((f) => (
        <div key={f.id} className={`${status} warn-t`} role="alert" data-testid={`${id}-send-failed`}>
          <Icon name="warn" size="s" />
          {canRetrySend(f) ? (
            <>
              {NOT_SENT[draftOf?.(f.id) ?? 'empty']}
              {draftOf?.(f.id) !== 'edited' && (
                <button type="button" className="btn sm" onClick={() => onRetry(f.id)}>
                  Retry
                </button>
              )}
            </>
          ) : (
            'Delivery unconfirmed. Check the conversation before sending again.'
          )}
          <button type="button" className="btn sm ghost" onClick={() => onDismiss(f.id)}>
            Dismiss
          </button>
        </div>
      ))}
    </>
  );
}
