import type { ChatItem, MethodResult } from '@aieditor/shared';

/** One item must fit the relay backlog even if its tool produced a long trace. */
export function connectItem(item: ChatItem, bytes: number): ChatItem {
  if (bytes <= 256 * 1024) return item;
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
  let budget = 512 * 1024;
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
