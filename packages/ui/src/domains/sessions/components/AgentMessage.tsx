import type { ChatItem } from '@aieditor/shared';
import { Markdown } from './Markdown.tsx';

export function AgentMessage({
  item,
  rel,
  sessionId,
}: {
  item: Extract<ChatItem, { kind: 'agent' }>;
  rel?: (s: string) => string;
  sessionId?: string | undefined;
}) {
  return (
    <>
      {item.shortened && <div className="xs t3">Shortened by Claude Code</div>}
      <Markdown text={item.text} rel={rel} sessionId={sessionId} />
    </>
  );
}
