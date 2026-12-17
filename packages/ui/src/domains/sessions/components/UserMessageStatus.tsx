import type { ChatItem } from '@aieditor/shared';
import { useCallback } from 'react';
import { toastError } from '../../../api/action.ts';
import { Icon } from '../../../design/Icon.tsx';
import { useApp } from '../../../state/app.tsx';

type Delivery = Extract<ChatItem, { kind: 'user' }>['delivery'];

/** Send or discard a message that was not sent (session.unsent); an error is toasted. */
export function useUnsent(sessionId: string): (itemId: string, action: 'send' | 'discard') => void {
  const { api, toast } = useApp();
  return useCallback(
    (itemId, action) =>
      void api.call('session.unsent', { sessionId, itemId, action }).catch((e) => toastError(e, toast)),
    [api, toast, sessionId],
  );
}

/**
 * The delivery line under a user message: queued (sent when the step ends), unconfirmed, or not sent with
 * Send now / Discard. Nothing for a delivered message. `testIds` prefixes the queued / not-sent test ids.
 */
export function UserMessageStatus({
  itemId,
  delivery,
  onUnsent,
  className = 'ag-deliv',
  testIds = 'msg',
}: {
  itemId: string;
  delivery: Delivery;
  onUnsent?: ((itemId: string, action: 'send' | 'discard') => void) | undefined;
  className?: string;
  testIds?: string;
}) {
  if (delivery === 'queued')
    return (
      <span className={className} data-testid={`${testIds}-queued`}>
        <Icon name="clock" size="s" />
        Queued · sent when the step ends
      </span>
    );
  if (delivery === 'unconfirmed') return <span className={`${className} warn-t`}>Delivery unconfirmed</span>;
  if (delivery !== 'not-sent') return null;
  return (
    <span className={`${className} warn-t`} data-testid={`${testIds}-not-sent`}>
      <Icon name="warn" size="s" />
      Not sent
      {onUnsent && (
        <>
          <button type="button" className="btn sm" onClick={() => onUnsent(itemId, 'send')}>
            Send now
          </button>
          <button type="button" className="btn sm ghost" onClick={() => onUnsent(itemId, 'discard')}>
            Discard
          </button>
        </>
      )}
    </span>
  );
}
