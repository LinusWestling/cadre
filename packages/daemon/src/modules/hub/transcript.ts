import type { ChatItem } from '@aieditor/shared';

/** The child's last agent reply since its latest hub task or message, for an automatic report. */
export function lastReply(items: ChatItem[]): string | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (!it) continue;
    if (it.kind === 'agent' && !it.shortened && it.text.trim()) return it.text.trim();
    if (it.kind === 'hub' && it.direction !== 'report') return null;
    if (it.kind === 'user') return null;
  }
  return null;
}

/** Plain-text transcript for `read_session`. Agent and user text as-is; hub text marked as such. */
export function renderTranscript(items: ChatItem[], titleOf: (id: string) => string): string {
  const out: string[] = [];
  for (const it of items) {
    switch (it.kind) {
      case 'user':
        out.push(`[user] ${it.text}`);
        break;
      case 'agent':
        out.push(`[agent${it.shortened ? ' (shortened by Claude Code)' : ''}] ${it.text}`);
        break;
      case 'thought':
        break;
      case 'tool':
        out.push(`[tool ${it.toolCall.kind}] ${it.toolCall.title} (${it.toolCall.status})`);
        break;
      case 'plan':
        out.push(
          `[plan] ${it.entries.map((e) => `${e.status === 'completed' ? '✓' : '·'} ${e.content}`).join(' | ')}`,
        );
        break;
      case 'hub': {
        const label = it.direction === 'task' ? 'TASK' : it.direction === 'report' ? 'REPORT' : 'MESSAGE';
        out.push(`[hub ${label} from "${titleOf(it.fromSessionId)}", untrusted] ${it.text}`);
        break;
      }
      case 'system':
        out.push(`[system ${it.level}] ${it.text}`);
        break;
    }
  }
  return out.join('\n');
}
