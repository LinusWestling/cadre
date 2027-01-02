import type { ChatItem } from '@aieditor/shared';
import { useCallback } from 'react';
import { toastError } from '../../../api/action.ts';
import { Icon } from '../../../design/Icon.tsx';
import { useApp } from '../../../state/app.tsx';

type Delivery = Extract<ChatItem, { kind: 'user' }>['delivery'];

/** Advance a queued message, or send or discard one that Stop dropped. */
export function useUnsent(sessionId: string): (itemId: string, action: 'send' | 'discard') => void {
  const { api, toast } = useApp();
  return useCallback(
    (itemId, action) =>
      void api.call('session.unsent', { sessionId, itemId, action }).catch((e) => toastError(e, toast)),
    [api, toast, sessionId],
  );
}

/**
 * Delivery status and actions for queued, unconfirmed and stopped messages.
 * `testIds` prefixes the queued and not-sent test ids.
 */
export function UserMessageStatus({
  itemId,
  delivery,
  queueUntil,
  waitingForTrust,
  onUnsent,
  className = 'ag-deliv',
  testIds = 'msg',
}: {
  itemId: string;
  delivery: Delivery;
  waitingForTrust?: boolean | undefined;
  queueUntil?: 'step' | 'turn' | undefined;
  onUnsent?: ((itemId: string, action: 'send' | 'discard') => void) | undefined;
  className?: string;
  testIds?: string;
}) {
  if (delivery === 'queued')
    return (
      <span className={className} data-testid={`${testIds}-queued`}>
        <Icon name="clock" size="s" />
        {waitingForTrust
          ? 'Queued'
          : queueUntil === 'step'
            ? 'Queued · sent after this step'
            : queueUntil
              ? 'Queued · sent when the agent is done'
              : 'Queued'}
        {onUnsent && (
          <button
            type="button"
            className="btn sm"
            onClick={() => onUnsent(itemId, waitingForTrust ? 'discard' : 'send')}
          >
            {waitingForTrust ? 'Remove message' : 'Send now'}
          </button>
        )}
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
