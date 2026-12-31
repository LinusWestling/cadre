import type { ChatItem, MethodResult, SessionSummary } from '@aieditor/shared';
import { fail } from './errors.ts';

/** One encrypted message. The channel refuses a larger one, brackets included. */
const MESSAGE_BYTES = 16 * 1024 * 1024;
export const fitsConnectMessage = (json: string) => Buffer.byteLength(json) + 2 <= MESSAGE_BYTES;

const ITEM_BYTES = 256 * 1024;
const PAGE_BYTES = 512 * 1024;

/** Older senders match on text. Leave room for escaped text, the user item and its event envelope. */
export function fitsConnectPrompt(text: string, clientSendId?: string): boolean {
  return (
    Buffer.byteLength(text) <= ITEM_BYTES &&
    (!!clientSendId || Buffer.byteLength(JSON.stringify(text)) + 1024 <= ITEM_BYTES)
  );
}

/** An immutable key avoids skipping rows if the previous page's last session disappears. */
export function connectSessionPage(list: SessionSummary[], after = ''): MethodResult<'session.listPage'> {
  const sessions: SessionSummary[] = [];
  let remaining = PAGE_BYTES;
  const rows = list.filter((s) => s.id > after).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const row of rows) {
    remaining -= Buffer.byteLength(JSON.stringify(row)) + 1;
    if (remaining < 0) {
      const last = sessions.at(-1);
      if (!last) return fail('unsupported', 'This session is too large to list. Open it on the desktop.');
      return { sessions, next: last.id };
    }
    sessions.push(row);
  }
  return { sessions };
}

/** One item must fit the relay backlog even if its tool produced a long trace. */
export function connectItem(item: ChatItem, bytes: number): ChatItem {
  if (bytes <= ITEM_BYTES) return item;
  if (item.kind === 'user' && item.clientSendId) {
    const { id, at, source, clientSendId, delivery, sentAt, queueUntil } = item;
    return {
      kind: 'user',
      id,
      at,
      source,
      clientSendId,
      delivery,
      sentAt,
      queueUntil,
      text: 'Open this large message on the desktop.',
    };
  }
  return {
    kind: 'system',
    level: 'info',
    at: item.at,
    id: item.id,
    text: 'Open this large message on the desktop.',
  };
}

type Transcript = Pick<MethodResult<'session.get'>, 'items' | 'partial' | 'cursor'>;
/** Keep the newest bounded tail. A truncated delta must instead replace the old view from a fresh snapshot. */
export function connectTranscript(read: (since?: string) => Transcript, since?: string): Transcript {
  const snapshot = read(since);
  let budget = PAGE_BYTES;
  const items: ChatItem[] = [];
  for (let i = snapshot.items.length - 1; i >= 0; i--) {
    const item = snapshot.items[i];
    if (!item) continue;
    const bytes = Buffer.byteLength(JSON.stringify(item));
    const visible = connectItem(item, bytes);
    budget -= (visible === item ? bytes : Buffer.byteLength(JSON.stringify(visible))) + 1;
    if (budget < 0) {
      if (snapshot.partial && since) return connectTranscript(read);
      items.push({
        kind: 'system',
        level: 'info',
        id: 'connect-history',
        at: item.at,
        text: 'Earlier messages are available on the desktop.',
      });
      break;
    }
    items.push(visible);
  }
  return { ...snapshot, items: items.reverse() };
}
